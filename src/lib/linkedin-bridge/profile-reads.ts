// Full profile reads after a scan (owner 2026-12-07): the LinkedIn profiles
// a scan found are read in full by the scanning user's extension, in their
// own LinkedIn session, at the bridge's fixed pace. Each read is a profile
// view under that user's account; reads and contact lookups share the
// daily profile-view cap (policy.dailyLookupCap).
//
// Queue: public.linkedin_bridge_profile_reads (migration 0012). The poll
// route hands out one read at a time, READ_GAP_MS apart; the extension
// opens the page in a background tab, reads it like "Add to ARIA" and posts
// the lines to /api/linkedin/bridge/profile-read.

import type { Candidate } from "@/lib/types";
import type { Svc } from "./server";

export type ReadPage = "profile" | "experience";

export interface ProfileReadRow {
  id: string;
  account_id: string;
  workspace_id: string;
  campaign_id: string;
  candidate_id: string;
  public_id: string;
  page: ReadPage;
  status: "queued" | "reading" | "done" | "failed" | "skipped";
  attempts: number;
  claim_until: string | null;
}

export const PROFILE_READ_COLUMNS = "id, account_id, workspace_id, campaign_id, candidate_id, public_id, page, status, attempts, claim_until";

/** A fixed 10 s between two reads (owner 2026-12-07: a minute a candidate
 *  "is far too long"); with the read itself, about 15-20 s a profile. The
 *  extension chains reads while more wait. Three tries; a claimed read
 *  comes back after 3 minutes. */
export const READ_GAP_MS = 10_000;
export const READ_MAX_ATTEMPTS = 3;
export const READ_CLAIM_MS = 3 * 60_000;
/** At most this many profiles queued by one scan. */
export const READS_PER_SCAN = 100;

/** The page the extension opens: the profile, or its "Show all
 *  experiences" page. Only these two shapes, built here. */
export function readPageUrl(publicId: string, page: ReadPage): string {
  const base = `https://www.linkedin.com/in/${publicId}/`;
  return page === "experience" ? `${base}details/experience/` : base;
}

/** The profile's id as a URL writes it ("jean-s%C3%A9bastien-…",
 *  "%E2%98%81khaled-…"). Decoded, an accent or a symbol failed the format
 *  check and two profiles of a live scan were never read (shift 477). */
export function urlPublicId(profileUrl: string): string | null {
  try {
    const match = /^\/in\/([^/?#]+)\/?$/.exec(new URL(profileUrl).pathname);
    return match ? encodeURIComponent(decodeURIComponent(match[1]!)) : null;
  } catch {
    return null;
  }
}

/** LinkedIn profiles to read, best score first, 100 at most. */
function readsOf(candidates: Candidate[], keep: (c: Candidate) => boolean): { candidateId: string; publicId: string }[] {
  return candidates
    .filter((c) => c.sourcePlatform === "LinkedIn" && !c.complianceFlags.anonymized && keep(c))
    .sort((a, b) => b.matchScore - a.matchScore)
    .map((c) => ({ candidateId: c.id, publicId: c.linkedinUrl ? urlPublicId(c.linkedinUrl) : null }))
    .filter((r): r is { candidateId: string; publicId: string } => Boolean(r.publicId) && /^[A-Za-z0-9%_-]{3,100}$/.test(r.publicId!))
    .slice(0, READS_PER_SCAN);
}

/** The LinkedIn profiles of a finished scan to read, best first. A run
 *  stamps its candidates with the run's id (unified-run.ts), not the
 *  provider's: both are accepted (the first live scan queued nothing,
 *  shift 477). */
export function readsForScan(candidates: Candidate[], campaignId: string, runIds: readonly string[]): { candidateId: string; publicId: string }[] {
  const runs = new Set(runIds.filter(Boolean));
  return readsOf(candidates, (c) => c.campaignId === campaignId && Boolean(c.sourceRunId) && runs.has(c.sourceRunId!));
}

/** Queue reads for the scanning user's paired extension. Already queued or
 *  read profiles are left as they are. Returns how many were queued, or
 *  null when the user has no paired extension. */
export async function queueProfileReads(
  svc: Svc,
  input: { workspaceId: string; userId: string; campaignId: string; reads: { candidateId: string; publicId: string }[] },
): Promise<number | null> {
  const { data: account, error } = await svc.from("linkedin_bridge_accounts").select("id")
    .eq("workspace_id", input.workspaceId).eq("user_id", input.userId).maybeSingle();
  if (error) throw new Error("linkedin_bridge_accounts read failed");
  if (!account) return null;
  if (!input.reads.length) return 0;
  const rows = input.reads.map((r) => ({
    account_id: (account as { id: string }).id, workspace_id: input.workspaceId, campaign_id: input.campaignId,
    candidate_id: r.candidateId, public_id: r.publicId, page: "profile" as const,
  }));
  const { error: insertError, count } = await svc.from("linkedin_bridge_profile_reads")
    .upsert(rows, { onConflict: "account_id,candidate_id,page", ignoreDuplicates: true, count: "exact" });
  if (insertError) throw new Error("linkedin_bridge_profile_reads insert failed");
  return count ?? rows.length;
}

/** Whether a read may be handed out now: under the daily cap shared with
 *  lookups, and a minute after the last one. */
export function readSlotOpen(input: { now: number; lookupsToday: number; readsToday: number; dailyCap: number; lastReadAt: number | null }): boolean {
  if (input.lookupsToday + input.readsToday >= input.dailyCap) return false;
  return input.lastReadAt === null || input.now - input.lastReadAt >= READ_GAP_MS;
}

/** The next read for this account, claimed, or null. Expired claims come
 *  back to the queue (or fail after READ_MAX_ATTEMPTS). */
export async function claimNextRead(
  svc: Svc,
  accountId: string,
  now: Date,
  limits: { dailyCap: number; lookupsToday: number },
): Promise<ProfileReadRow | null> {
  const nowIso = now.toISOString();
  // Claims the extension never answered.
  const { data: stale } = await svc.from("linkedin_bridge_profile_reads").select(PROFILE_READ_COLUMNS)
    .eq("account_id", accountId).eq("status", "reading").lt("claim_until", nowIso).limit(10);
  for (const row of (stale as ProfileReadRow[] | null) ?? []) {
    const failed = row.attempts >= READ_MAX_ATTEMPTS;
    await svc.from("linkedin_bridge_profile_reads").update({
      status: failed ? "failed" : "queued", claim_until: null, updated_at: nowIso,
      ...(failed ? { error: "The extension did not answer after several tries. Is LinkedIn open in this browser?" } : {}),
    }).eq("id", row.id).eq("status", "reading");
  }
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const [{ count: readsToday }, { data: last }] = await Promise.all([
    svc.from("linkedin_bridge_profile_reads").select("id", { count: "exact", head: true }).eq("account_id", accountId).gte("read_at", since),
    svc.from("linkedin_bridge_profile_reads").select("read_at, updated_at, status").eq("account_id", accountId)
      .in("status", ["done", "reading", "failed", "skipped"]).order("updated_at", { ascending: false }).limit(1),
  ]);
  const lastRow = ((last as { updated_at: string }[] | null) ?? [])[0];
  const open = readSlotOpen({
    now: now.getTime(), lookupsToday: limits.lookupsToday, readsToday: readsToday ?? 0, dailyCap: limits.dailyCap,
    lastReadAt: lastRow ? Date.parse(lastRow.updated_at) : null,
  });
  if (!open) return null;
  const { data: next } = await svc.from("linkedin_bridge_profile_reads").select(PROFILE_READ_COLUMNS)
    .eq("account_id", accountId).eq("status", "queued").order("page", { ascending: true }).order("requested_at", { ascending: true }).limit(1);
  const row = ((next as ProfileReadRow[] | null) ?? [])[0];
  if (!row) return null;
  const { data: claimed } = await svc.from("linkedin_bridge_profile_reads")
    .update({ status: "reading", claim_until: new Date(now.getTime() + READ_CLAIM_MS).toISOString(), attempts: Math.min(10, row.attempts + 1), updated_at: nowIso })
    .eq("id", row.id).eq("status", "queued").select(PROFILE_READ_COLUMNS);
  return ((claimed as ProfileReadRow[] | null) ?? [])[0] ?? null;
}

/** Reads still waiting for this account (the extension chains them). */
export async function readsWaiting(svc: Svc, accountId: string): Promise<boolean> {
  const { count, error } = await svc.from("linkedin_bridge_profile_reads").select("id", { count: "exact", head: true })
    .eq("account_id", accountId).eq("status", "queued");
  if (error) return false;
  return (count ?? 0) > 0;
}

/** Counts for one campaign, and the candidate being read now, for the
 *  scan's progress. */
export async function readCounts(svc: Svc, accountId: string, campaignId: string):
  Promise<{ counts: Record<ProfileReadRow["status"], number>; readingCandidateId: string | null }> {
  const { data, error } = await svc.from("linkedin_bridge_profile_reads").select("status, candidate_id")
    .eq("account_id", accountId).eq("campaign_id", campaignId).eq("page", "profile");
  if (error) throw new Error("linkedin_bridge_profile_reads read failed");
  const counts = { queued: 0, reading: 0, done: 0, failed: 0, skipped: 0 };
  let readingCandidateId: string | null = null;
  for (const row of (data as { status: ProfileReadRow["status"]; candidate_id: string }[] | null) ?? []) {
    counts[row.status] += 1;
    if (row.status === "reading") readingCandidateId = row.candidate_id;
  }
  return { counts, readingCandidateId };
}
