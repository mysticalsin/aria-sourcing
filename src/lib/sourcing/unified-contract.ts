import { z } from "zod";
import type { Campaign } from "@/lib/types";
import { clip } from "@/lib/utils";
import type { SearchHit } from "./web-leads";

export const SourceChoiceSchema = z.object({
  // WebSearch: public LinkedIn profiles found through Claude's web search.
  // StackOverflow: top answerers on the role's tags (public Stack Exchange API).
  source: z.enum(["WebSearch", "GitHub", "StackOverflow"]),
  query: z.string().trim().min(1).max(256),
  // LinkedIn via web search up to 100 profiles (the results of a run are
  // paid for anyway); GitHub and Stack Overflow are capped at 20
  // (orderedSteps), each profile costs one call of a free quota.
  limit: z.number().int().min(1).max(100),
  // WebSearch: the scanning user's LinkedIn extension reads each profile
  // found in full, as part of the scan (owner 2026-12-07; absent = yes when
  // the extension is paired; linkedin-bridge/scan-reads.ts).
  readFullProfiles: z.boolean().optional(),
}).strict();
export const SourcePlanSchema = z.array(SourceChoiceSchema).min(1).max(3)
  .refine((sources) => new Set(sources.map((s) => s.source)).size === sources.length);
export type SourceChoice = z.infer<typeof SourceChoiceSchema>;
/** A saved step can still name "LinkedIn": the Apify source, retired by the
 *  owner on 2026-11-06. It can no longer be planned; an old run's step ends
 *  without any provider call. */
export type StoredSource = SourceChoice["source"] | "LinkedIn";
export type SourceStep = Omit<SourceChoice, "source"> & {
  source: StoredSource;
  status: "queued" | "starting" | "running" | "completed" | "failed" | "uncertain";
  found: number; added: number; duplicates: number; excluded: number;
  /** Why profiles were left out, grouped (no names: those people were not kept). */
  exclusions?: { reason: string; count: number }[];
  /** The people left out, with their profile link: kept on the campaign's
   *  latest run only (forgotten when the next run starts). */
  excludedProfiles?: { name: string; url: string; reason: string }[];
  /** Of the profiles added, how many have their role still to verify. */
  toVerify?: number;
  /** Known profiles found again and completed (place, title...). */
  refreshed?: number;
  /** While a web search runs: searches made of those planned, LinkedIn
   *  profiles seen so far, when it started (the panel shows it live). */
  progress?: { searches: number; planned: number; seen: number; startedAt: string };
  /** LinkedIn via web search: of the profiles added, how many came from the
   *  reserve (no search paid for them), and how many valid profiles beyond
   *  the requested number were kept in reserve for the campaign's next run. */
  fromReserve?: number;
  reserved?: number;
  /** Server-only (never in publicSourcingJob): the reserve itself. Valid
   *  profiles a paid search returned beyond the requested number; the next
   *  run of the campaign takes them first and searches only when they do not
   *  cover its number. Held by the latest run that holds one, at most
   *  RESERVE_MAX profiles, each forgotten RESERVE_MAX_AGE_DAYS after it was found. */
  reserve?: ReserveHit[];
  error?: string;
  // Server-owned provider binding; never accepted in a browser request.
  providerRunId?: string; externalRunId?: string; datasetId?: string;
};
/** A search result kept in reserve, with when the paid search found it. */
export type ReserveHit = SearchHit & { foundAt: string };
export const RESERVE_MAX = 250;
export const RESERVE_MAX_AGE_DAYS = 30;
/** The reserve still worth using: well-formed, recent enough, one per URL. */
export function usableReserve(hits: unknown, now = Date.now()): ReserveHit[] {
  if (!Array.isArray(hits)) return [];
  const oldest = now - RESERVE_MAX_AGE_DAYS * 86_400_000;
  const seen = new Set<string>();
  return hits.filter((h): h is ReserveHit => typeof h === "object" && h !== null && typeof h.url === "string" && typeof h.title === "string"
    && typeof h.snippet === "string" && typeof h.foundAt === "string" && Date.parse(h.foundAt) >= oldest && !seen.has(h.url) && Boolean(seen.add(h.url)))
    .slice(0, RESERVE_MAX);
}
export interface CampaignSourcingJob {
  id: string; workspace_id: string; actor_id: string; campaign_id: string;
  campaign_snapshot: Record<string, unknown>;
  status: "active" | "completed" | "partial" | "failed";
  steps: SourceStep[]; revision: number;
  claim_token: string | null; claim_until: string | null;
  created_at: string;
}
export function campaignSourcingBasis(campaign: Campaign): Record<string, unknown> {
  return { jobAnalysis: campaign.jobAnalysis, scoringWeights: campaign.scoringWeights,
    sourcingStrategy: campaign.sourcingStrategy, status: campaign.status };
}
/** Labels for the operator. The enum values are stored in saved runs. */
export const SOURCE_LABELS: Record<StoredSource, string> = {
  WebSearch: "LinkedIn via web search",
  GitHub: "GitHub",
  StackOverflow: "Stack Overflow top answerers",
  LinkedIn: "LinkedIn via Apify (retired)",
};
/** Claude web searches for one run: the reviewed query, the planned
 *  variants and two job-seeker searches (linkedin-search-plan.ts). Each search
 *  returns about ten results, of which the role and location checks keep part. */
export function webSearchBudget(limit: number): number {
  // Up to 16 (was 12): the searches on the role in people's own words and on
  // their stated years always run, and must leave room for the title, skill
  // and town variants (shift 477).
  return Math.min(16, Math.max(6, Math.ceil(limit / 4) + 4));
}
/** GitHub and Stack Overflow: each profile costs a call of a free quota. */
export const GITHUB_MAX_LIMIT = 20;
const SOURCE_ORDER: SourceChoice["source"][] = ["WebSearch", "GitHub", "StackOverflow"];
export function orderedSteps(plan: SourceChoice[]): SourceStep[] {
  return [...plan].sort((a, b) => SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source))
    .map((s) => ({ ...s, limit: s.source === "WebSearch" ? s.limit : Math.min(s.limit, GITHUB_MAX_LIMIT),
      status: "queued", found: 0, added: 0, duplicates: 0, excluded: 0 }));
}
/** Exclusion reasons grouped for the run panel, most frequent first. A
 *  distance in the reason ("Based in Lyon, 392 km from Paris ...") stays: it
 *  tells the operator whether to widen the search area. */
export function summarizeExclusions(skipped: { reason: string }[], max = 8): { reason: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const { reason } of skipped) {
    const key = clip(reason.trim(), 200) || "Excluded";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)).slice(0, max);
}
export function jobStatus(steps: SourceStep[]): CampaignSourcingJob["status"] {
  if (steps.some((s) => ["queued", "starting", "running"].includes(s.status))) return "active";
  if (steps.every((s) => s.status === "completed")) return "completed";
  return steps.some((s) => s.status === "completed") ? "partial" : "failed";
}
export function publicSourcingJob(job: CampaignSourcingJob, actorId: string, administrator = false) {
  return { id: job.id, campaignId: job.campaign_id, status: job.status,
    createdAt: job.created_at, canAdvance: job.actor_id === actorId, canClose: administrator || job.actor_id === actorId,
    steps: job.steps.map(({ source, query, limit, status, found, added, duplicates, excluded, exclusions, excludedProfiles, toVerify, refreshed, progress, fromReserve, reserved, error }) =>
      ({ source, query, limit, status, found, added, duplicates, excluded, exclusions: exclusions ?? [], excludedProfiles: excludedProfiles ?? [], toVerify: toVerify ?? 0, refreshed: refreshed ?? 0, progress: progress ?? null,
        fromReserve: fromReserve ?? 0, reserved: reserved ?? 0, error })) };
}
export type PublicSourcingJob = ReturnType<typeof publicSourcingJob>;

const PROFILE_LINK = /^https:\/\/(?:www\.linkedin\.com\/in\/|github\.com\/|stackoverflow\.com\/users\/)/;

/** The left-out people worth showing: a safe profile link, no duplicates. */
export function excludedProfilesOf(skipped: { name: string; reason: string; url?: string }[], max = 150): { name: string; url: string; reason: string }[] {
  return skipped
    .filter((x): x is { name: string; reason: string; url: string } => Boolean(x.url && PROFILE_LINK.test(x.url)) && !x.reason.startsWith("Duplicate"))
    .slice(0, max)
    .map(({ name, url, reason }) => ({ name: clip(name, 120), url: clip(url, 300), reason: clip(reason, 200) }));
}
