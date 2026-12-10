"use client";

/**
 * Browser side of the shared workspace. The session lives in httpOnly cookies
 * the page cannot read, so the browser holds no Supabase client and no token:
 * every read and write goes to this app's own routes, which run the queries
 * with the caller's session (src/lib/supabase/workspace-data.ts, RLS).
 *
 * Same results as before: a transport failure is "unavailable", never an
 * empty or signed-out workspace.
 */

import type { WorkspaceState } from "@/lib/types";
import { supabaseEnabled } from "./config";
import type {
  CurrentUser,
  RemoteAgentSeatsLoad,
  RemoteLoad,
  SaveResult,
} from "./workspace-data";

export type {
  CurrentUser,
  RemoteAgentSeatsLoad,
  RemoteLoad,
  RemoteReadyLoad,
  RemoteSignedOutLoad,
  RemoteStateVersion,
  RemoteUnavailableLoad,
  SaveResult,
} from "./workspace-data";

async function getJson<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T | null }> {
  const res = await fetch(path, { credentials: "same-origin", cache: "no-store", ...init });
  const body = (await res.json().catch(() => null)) as T | null;
  return { status: res.status, body };
}

/** The workspace_state version only; `undefined` = unavailable. */
export async function loadRemoteVersion(workspaceId: string): Promise<string | null | undefined> {
  if (!supabaseEnabled || !workspaceId) return undefined;
  try {
    const { body } = await getJson<{ ok?: boolean; updatedAt?: string | null }>(
      `/api/workspace/version?workspaceId=${encodeURIComponent(workspaceId)}`,
    );
    return body?.ok === true ? body.updatedAt ?? null : undefined;
  } catch {
    return undefined;
  }
}

/** The signed-in user. Returns null in demo mode / signed out. */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  if (!supabaseEnabled) return null;
  try {
    const { body } = await getJson<{ user?: CurrentUser | null }>("/api/auth/me");
    return body?.user ?? null;
  } catch {
    return null;
  }
}

function isRemoteLoad(value: unknown): value is RemoteLoad {
  const status = (value as { status?: unknown } | null)?.status;
  return status === "ready" || status === "signed_out" || status === "unavailable";
}

/** Load this user's shared workspace state (see /api/workspace). */
export async function loadRemoteState(): Promise<RemoteLoad> {
  if (!supabaseEnabled) return { status: "unavailable", dependency: "auth" };
  try {
    const { body } = await getJson<RemoteLoad>("/api/workspace");
    return isRemoteLoad(body) ? body : { status: "unavailable", dependency: "auth" };
  } catch (err) {
    console.warn("loadRemoteState error:", err);
    return { status: "unavailable", dependency: "auth" };
  }
}

export async function loadRemoteAgentSeats(): Promise<RemoteAgentSeatsLoad> {
  if (!supabaseEnabled) return { status: "unavailable", dependency: "agent_seats" };
  try {
    const { body } = await getJson<RemoteAgentSeatsLoad>("/api/workspace/seats");
    return body?.status === "ready" && Array.isArray(body.seats)
      ? body
      : { status: "unavailable", dependency: "agent_seats" };
  } catch (err) {
    console.warn("agent_seats load error:", err);
    return { status: "unavailable", dependency: "agent_seats" };
  }
}

/** Above this size a save is gzipped (about 8x smaller for workspace JSON). */
const GZIP_FROM_BYTES = 32_768;

/**
 * The whole workspace is sent on every save (megabytes once a team has
 * sourced a few thousand candidates): gzip it in the browser when it is big
 * and the browser can. /api/workspace inflates it with a size cap.
 */
async function compressedJson(json: string): Promise<{ headers: Record<string, string>; body: BodyInit }> {
  const plain = { headers: { "Content-Type": "application/json" }, body: json };
  if (json.length < GZIP_FROM_BYTES || typeof CompressionStream === "undefined") return plain;
  try {
    const stream = new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"));
    const gzipped = await new Response(stream).arrayBuffer();
    return { headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" }, body: gzipped };
  } catch {
    return plain;
  }
}

/**
 * Persist the full workspace state document with OPTIMISTIC CONCURRENCY
 * (`expectedUpdatedAt`; null for the first save). A conflict returns the
 * latest shared state instead of overwriting a teammate's change.
 */
export async function saveRemoteState(
  workspaceId: string,
  state: WorkspaceState,
  expectedUpdatedAt: string | null,
): Promise<SaveResult> {
  if (!supabaseEnabled || !workspaceId) return { ok: false };
  try {
    const upload = await compressedJson(JSON.stringify({ workspaceId, state, expectedUpdatedAt }));
    const { body } = await getJson<SaveResult>("/api/workspace", {
      method: "PUT",
      headers: upload.headers,
      body: upload.body,
    });
    return body && typeof body.ok === "boolean" ? body : { ok: false };
  } catch (err) {
    console.warn("saveRemoteState error:", err);
    return { ok: false };
  }
}

/** Email + password sign-in on the server (httpOnly session cookies). */
export async function signInWithPassword(
  email: string,
  password: string,
): Promise<{ ok: true } | { ok: false; error: "invalid_credentials" | "not_confirmed" | "rate_limited" | "unavailable" }> {
  try {
    const { status, body } = await getJson<{ ok?: boolean; error?: string }>("/api/auth/password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    if (body?.ok === true) return { ok: true };
    if (status === 429) return { ok: false, error: "rate_limited" };
    if (body?.error === "invalid_credentials" || body?.error === "not_confirmed") return { ok: false, error: body.error };
    if (status === 400) return { ok: false, error: "invalid_credentials" };
    return { ok: false, error: "unavailable" };
  } catch {
    return { ok: false, error: "unavailable" };
  }
}

/** End this browser's session, or every session of the account (`global`). */
export async function signOutOnServer(scope: "local" | "global" = "local"): Promise<void> {
  await fetch(`/auth/signout${scope === "global" ? "?scope=global" : ""}`, {
    method: "POST",
    credentials: "same-origin",
    redirect: "manual",
  }).catch(() => undefined);
}
