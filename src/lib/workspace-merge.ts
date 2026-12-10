/* ============================================================================
   Three-way merge of the shared workspace document.

   Everyone in a workspace edits one JSON document. A save only lands on the
   exact version it was computed from (optimistic concurrency, see
   src/lib/supabase/workspace-data.ts). When a teammate or a server job saved
   first, the browser used to drop its own edit and reload the team's
   version. It now rebases instead: the changes made since the last synced
   version (base -> ours) are replayed on the latest server version
   (base -> theirs), entity by entity, and the result is saved again.

   Rules:
   - A value only one side changed takes that side's value.
   - Lists of objects that all carry a unique string `id` merge per id:
     additions from both sides are kept, a deletion on either side wins over
     an edit, an item both sides edited merges field by field.
   - Objects merge key by key. When both sides changed the same value
     differently, ours wins: it is the newest action of the person at the
     keyboard, and the teammate's own save already landed.
   - Lists of unique strings (tags, ids) merge as sets.
   - An erasure tombstone (anonymized candidate) is never merged: it is taken
     whole, because the database refuses any other version of it.
   - `activeCampaignId` is each person's own selection: ours is kept while
     that campaign still exists.

   Pure and synchronous; no React, no I/O.
   ========================================================================== */

import type { WorkspaceState } from "@/lib/types";

type Json = unknown;
type Entity = Record<string, unknown> & { id: string };

export interface WorkspaceMergeResult {
  state: WorkspaceState;
  /** Items we had changed that a teammate deleted (the deletion won). */
  dropped: number;
}

const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);

function isPlainObject(value: Json): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Keys whose value is not undefined: JSON drops undefined, so an absent key
 *  and a key set to undefined are the same saved document. */
function definedKeys(value: Record<string, unknown>): string[] {
  return Object.keys(value).filter((key) => value[key] !== undefined);
}

/** Structural equality of JSON-shaped values (what a save round-trip keeps). */
export function jsonEqual(a: Json, b: Json): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b);
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!jsonEqual(a[i], b[i])) return false;
    return true;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = definedKeys(left);
  if (keys.length !== definedKeys(right).length) return false;
  for (const key of keys) {
    if (!hasOwn(right, key) || !jsonEqual(left[key], right[key])) return false;
  }
  return true;
}

function isEntityList(list: Json[]): list is Entity[] {
  const seen = new Set<string>();
  for (const item of list) {
    if (!isPlainObject(item) || typeof item.id !== "string" || seen.has(item.id)) return false;
    seen.add(item.id);
  }
  return true;
}

function isStringSet(list: Json[]): list is string[] {
  return list.every((item) => typeof item === "string") && new Set(list).size === list.length;
}

function isTombstone(value: Json): boolean {
  if (!isPlainObject(value)) return false;
  const flags = value.complianceFlags;
  return isPlainObject(flags) && flags.anonymized === true;
}

interface MergeContext {
  dropped: number;
}

function merge3(base: Json, ours: Json, theirs: Json, ctx: MergeContext): Json {
  if (ours === base || jsonEqual(ours, base)) return theirs;
  if (theirs === base || jsonEqual(theirs, base)) return ours;
  if (jsonEqual(ours, theirs)) return theirs;
  if (Array.isArray(ours) && Array.isArray(theirs)) {
    const before = Array.isArray(base) ? base : [];
    if (isEntityList(ours) && isEntityList(theirs) && isEntityList(before)) {
      return mergeEntityList(before, ours, theirs, ctx);
    }
    if (isStringSet(ours) && isStringSet(theirs) && isStringSet(before)) {
      return mergeStringSet(before, ours, theirs);
    }
    return ours;
  }
  if (isPlainObject(ours) && isPlainObject(theirs)) {
    return mergeObject(isPlainObject(base) ? base : {}, ours, theirs, ctx);
  }
  return ours;
}

function mergeObject(
  base: Record<string, unknown>,
  ours: Record<string, unknown>,
  theirs: Record<string, unknown>,
  ctx: MergeContext,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let allTheirs = true;
  let allOurs = true;
  const keys = new Set([...Object.keys(theirs), ...Object.keys(ours)]);
  for (const key of keys) {
    const value = merge3(base[key], ours[key], theirs[key], ctx);
    if (value !== theirs[key]) allTheirs = false;
    if (value !== ours[key]) allOurs = false;
    if (value !== undefined) out[key] = value;
  }
  // Keep references when one side came through whole (cheap later checks).
  if (allTheirs) return theirs;
  if (allOurs) return ours;
  return out;
}

function mergeItem(base: Entity | undefined, ours: Entity, theirs: Entity, ctx: MergeContext): Json {
  if (isTombstone(theirs)) return theirs;
  if (isTombstone(ours)) return ours;
  return merge3(base, ours, theirs, ctx);
}

function mergeEntityList(base: Entity[], ours: Entity[], theirs: Entity[], ctx: MergeContext): Entity[] {
  const baseById = new Map(base.map((item) => [item.id, item]));
  const oursById = new Map(ours.map((item) => [item.id, item]));
  const theirsIds = new Set(theirs.map((item) => item.id));

  // Their order is the skeleton (it is what the team sees now).
  const skeleton: Entity[] = [];
  for (const item of theirs) {
    const mine = oursById.get(item.id);
    const before = baseById.get(item.id);
    if (mine === undefined) {
      // In base and gone from ours: we deleted it. Deletion wins.
      if (before !== undefined && !isTombstone(item)) continue;
      skeleton.push(item);
      continue;
    }
    skeleton.push(mergeItem(before, mine, item, ctx) as Entity);
  }

  // Items we added go right after the item that precedes them in our list
  // (or first), so a new candidate stays where it was shown.
  const placed = new Set(skeleton.map((item) => item.id));
  const insertAfter = new Map<string | null, Entity[]>();
  let anchor: string | null = null;
  for (const item of ours) {
    if (placed.has(item.id)) {
      anchor = item.id;
      continue;
    }
    const before = baseById.get(item.id);
    if (before !== undefined && !theirsIds.has(item.id)) {
      // A teammate deleted it. Deletion wins; count it when we had edited it.
      if (item !== before && !jsonEqual(item, before)) ctx.dropped += 1;
      continue;
    }
    const group = insertAfter.get(anchor) ?? [];
    group.push(item);
    insertAfter.set(anchor, group);
  }
  if (insertAfter.size === 0) return sameList(skeleton, theirs) ? theirs : skeleton;
  const merged: Entity[] = [...(insertAfter.get(null) ?? [])];
  for (const item of skeleton) {
    merged.push(item);
    const group = insertAfter.get(item.id);
    if (group) merged.push(...group);
  }
  return merged;
}

function sameList(a: Json[], b: Json[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

function mergeStringSet(base: string[], ours: string[], theirs: string[]): string[] {
  const before = new Set(base);
  const mine = new Set(ours);
  const team = new Set(theirs);
  const kept = theirs.filter((item) => !(before.has(item) && !mine.has(item)));
  const added = ours.filter((item) => !before.has(item) && !team.has(item));
  return [...kept, ...added];
}

/**
 * Replay base -> ours on top of theirs. `needsSave` is false when nothing of
 * ours is left to apply (the campaign selection alone is never saved for the
 * team), so callers can tell "already in sync" from "still has edits".
 */
export function mergeWorkspaceStates(
  base: WorkspaceState,
  ours: WorkspaceState,
  theirs: WorkspaceState,
): WorkspaceMergeResult & { needsSave: boolean } {
  const ctx: MergeContext = { dropped: 0 };
  // The selection is personal: align it so it never counts as an edit.
  const selection = theirs.activeCampaignId;
  const merged = mergeObject(
    { ...base, activeCampaignId: selection } as unknown as Record<string, unknown>,
    { ...ours, activeCampaignId: selection } as unknown as Record<string, unknown>,
    theirs as unknown as Record<string, unknown>,
    ctx,
  ) as unknown as WorkspaceState;
  return {
    state: keepSelection(merged, ours.activeCampaignId),
    dropped: ctx.dropped,
    needsSave: merged !== theirs,
  };
}

/** Keep this person's selected campaign while it still exists. */
export function keepSelection(state: WorkspaceState, selected: string | null | undefined): WorkspaceState {
  if (selected === undefined || state.activeCampaignId === selected) return state;
  if (selected !== null && !state.campaigns.some((campaign) => campaign.id === selected)) return state;
  return { ...state, activeCampaignId: selected };
}

/** True when `state` differs from `base` only by the campaign selection
 *  (top-level references are kept by the store's immutable updates). */
export function onlySelectionChanged(base: WorkspaceState, state: WorkspaceState): boolean {
  if (base === state) return false;
  const keys = new Set([...Object.keys(base), ...Object.keys(state)]);
  for (const key of keys) {
    if (key === "activeCampaignId") continue;
    if ((base as unknown as Record<string, unknown>)[key] !== (state as unknown as Record<string, unknown>)[key]) {
      return false;
    }
  }
  return base.activeCampaignId !== state.activeCampaignId;
}
