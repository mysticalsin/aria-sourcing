import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import type { Campaign, WorkspaceState } from "@/lib/types";
import { evaluateNeedReadiness } from "@/lib/needs/readiness";
import { mapGithubCandidates, mapWebSearchCandidates, refreshKnownProfiles, type SourceResult } from "./candidate-mappers";
import { extractLead, type SearchHit, type WebLead } from "./web-leads";
import { canonicalLinkedInProfileUrl } from "./claude-web-search";
import { compareForOutreach } from "./job-seeking";
import { previousWebSearchRuns } from "./linkedin-search-plan";
import { roleToVerify } from "./role-check";
import { effectiveWeights } from "@/lib/skills";
import { candidateProfileIdentity } from "@/lib/rules";
import { campaignAllowsLiveSourcing } from "./campaign-lifecycle";
import { computeCampaignMetrics, firstInterviewElapsedHours, realFunnelFacts } from "@/lib/metrics";
import { clearDiscoveryCriteria, clearWebSearchDiscovery } from "./provider-egress";
import type { ProviderClearance } from "./provider-transport";
import type { GithubUser } from "./github-identity";
import { campaignSourcingBasis, excludedProfilesOf, jobStatus, summarizeExclusions, usableReserve, RESERVE_MAX, type CampaignSourcingJob, type ReserveHit, type SourceChoice, type SourceStep } from "./unified-contract";

export interface SourcingWorkspace { state: WorkspaceState; updatedAt: string }
export interface UnifiedRunRepository {
  readWorkspace(): Promise<SourcingWorkspace>;
  claim(job: CampaignSourcingJob, token: string, steps: SourceStep[]): Promise<boolean>;
  bind(job: CampaignSourcingJob, token: string, steps: SourceStep[]): Promise<void>;
  reserve(source: SourceChoice["source"], key: string, campaignId: string): Promise<string>;
  settle(providerRunId: string, succeeded: boolean, externalRunId?: string, datasetId?: string): Promise<void>;
  finish(job: CampaignSourcingJob, token: string, steps: SourceStep[], workspace: SourcingWorkspace, state?: WorkspaceState): Promise<"saved" | "conflict" | { blockedIds: string[] }>;
  /** The web search reserve held by the campaign's other runs (absent: none). */
  readReserve?(job: CampaignSourcingJob): Promise<unknown[]>;
  /** Once this run holds what is left of the reserve, the campaign's other
   *  runs forget theirs: one copy, on the latest run. */
  dropOlderReserves?(job: CampaignSourcingJob): Promise<void>;
}
export interface UnifiedProviders {
  github(clearance: ProviderClearance, query: string, count: number, signal: AbortSignal): Promise<GithubUser[]>;
  /** Claude web search over public LinkedIn profiles; resolves the key and records spend. */
  webSearch(clearance: ProviderClearance, query: string, count: number, campaign: Campaign, signal: AbortSignal, offset?: number,
    onProgress?: (progress: { searches: number; planned: number; seen: number }) => void): Promise<{ ok: true; hits: SearchHit[] } | { ok: false; error: string }>;
  /** Stack Overflow top answerers on the query's tags (public API). */
  stackOverflow?(clearance: ProviderClearance, query: string, count: number, signal: AbortSignal): Promise<WebLead[]>;
}
export function reviewedCampaign(workspace: SourcingWorkspace, id: string): Campaign {
  const campaign = workspace.state.campaigns.find((c) => c.id === id);
  if (!campaign || !campaignAllowsLiveSourcing(campaign.status) || !evaluateNeedReadiness(campaign.jobAnalysis).ready) {
    throw new Error("Complete and review an active campaign brief before sourcing.");
  }
  return campaign;
}
function currentCampaign(workspace: SourcingWorkspace, job: CampaignSourcingJob): Campaign {
  const campaign = reviewedCampaign(workspace, job.campaign_id);
  if (!isDeepStrictEqual(campaignSourcingBasis(campaign), job.campaign_snapshot)) {
    throw new Error("The campaign brief changed. Close this run and review a new search.");
  }
  return campaign;
}
function addResults(state: WorkspaceState, campaign: Campaign, result: SourceResult): WorkspaceState {
  const updatedById = new Map((result.updated ?? []).map((c) => [c.id, c]));
  const candidates = [...result.accepted, ...state.candidates.map((c) => updatedById.get(c.id) ?? c)];
  const next = { ...state, candidates };
  return { ...next, campaigns: state.campaigns.map((c) => c.id !== campaign.id ? c : { ...c,
    metrics: computeCampaignMetrics(candidates.filter((p) => p.campaignId === c.id), c.metrics,
      firstInterviewElapsedHours(state.bookings.filter((b) => b.campaignId === c.id), c.createdAt),
      realFunnelFacts(next, { live: !state.settings.dryRunMode, campaignId: c.id })) }) };
}
/** Advance at most one source operation. All paid starts are durably marked
 * before egress; an expired/ambiguous start is never automatically retried. */
export async function advanceUnifiedRun(job: CampaignSourcingJob, repo: UnifiedRunRepository, providers: UnifiedProviders, now = Date.now()): Promise<void> {
  if (job.status !== "active" || (job.claim_until && Date.parse(job.claim_until) > now)) return;
  const index = job.steps.findIndex((s) => ["queued", "starting", "running"].includes(s.status));
  if (index < 0) return;
  const steps = structuredClone(job.steps);
  const step = steps[index];
  // Paid starts are never repeated: an interrupted web search was billed.
  const interruptedStart = step.source === "WebSearch" && step.status === "starting";
  if (step.status === "queued") step.status = "starting";
  const token = randomUUID();
  if (!(await repo.claim(job, token, steps))) return;

  const finish = async (map?: (state: WorkspaceState, campaign: Campaign) => SourceResult) => {
    const erased = new Set<string>();
    const identity = (c: WorkspaceState["candidates"][number]) => candidateProfileIdentity(c.linkedinUrl || c.githubUrl || c.sourceUrl || c.email);
    for (let attempt = 0; attempt < 4; attempt++) {
      const ws = await repo.readWorkspace();
      const campaign = currentCampaign(ws, job);
      let next: WorkspaceState | undefined;
      if (map) {
        const mapped = map(ws.state, campaign);
        const blocked = mapped.accepted.filter((c) => erased.has(identity(c)));
        mapped.accepted = mapped.accepted.filter((c) => !erased.has(identity(c)));
        mapped.skipped.push(...blocked.map((c) => ({ name: c.name, reason: "Erased identity" })));
        mapped.accepted = mapped.accepted.map((c) => ({ ...c, sourceRunId: job.id }));
        step.added = mapped.accepted.length;
        step.duplicates = mapped.skipped.filter((s) => s.reason.startsWith("Duplicate")).length;
        step.excluded = mapped.skipped.length - step.duplicates;
        step.exclusions = summarizeExclusions(mapped.skipped.filter((x) => !x.reason.startsWith("Duplicate")));
        step.excludedProfiles = excludedProfilesOf(mapped.skipped);
        step.toVerify = mapped.accepted.filter(roleToVerify).length;
        step.refreshed = mapped.updated?.length ?? 0;
        next = addResults(ws.state, campaign, mapped);
      }
      const result = await repo.finish(job, token, steps, ws, next);
      if (result === "saved") return;
      if (typeof result === "object" && next) {
        for (const c of next.candidates) if (result.blockedIds.includes(c.id)) erased.add(identity(c));
      }
    }
    // The lease expires and a later poll can safely refetch read-only results.
    throw new Error("Workspace changed repeatedly. Resume this run to save its results.");
  };
  if (step.source === "LinkedIn") {
    // A step saved before Apify was retired: it ends here, nothing is called.
    step.status = "failed";
    step.error = "LinkedIn search through Apify was removed. Start a new run with LinkedIn via web search.";
    await finish(); return;
  }
  const ws = await repo.readWorkspace();
  const campaign = currentCampaign(ws, job);
  const clearance = step.source === "WebSearch"
    ? clearWebSearchDiscovery({ query: step.query }, campaign)
    : clearDiscoveryCriteria(step.source === "StackOverflow" ? "Stack Overflow" : "GitHub", { query: step.query }, campaign);
  if (!clearance.ok) { step.status = "failed"; step.error = clearance.error; await finish(); return; }
  if (interruptedStart) {
    step.status = "uncertain";
    step.error = "The web search was interrupted before its results were saved. Start a new run to search again; no paid retry was made.";
    await finish(); return;
  }

  if (step.source === "GitHub") {
    let users: GithubUser[];
    try {
      step.providerRunId ??= await repo.reserve(step.source, `campaign:${job.id}:github`, job.campaign_id);
      await repo.bind(job, token, steps);
      // Recheck immediately before provider access; the route also checks role.
      currentCampaign(await repo.readWorkspace(), job);
      users = (await providers.github(clearance.clearance, step.query, step.limit, AbortSignal.timeout(45_000))).slice(0, step.limit);
    } catch {
      step.status = "failed"; step.error = "GitHub search failed or its daily quota was reached. Check the connection and retry with a new run.";
      if (step.providerRunId) await repo.settle(step.providerRunId, false);
      await finish(); return;
    }
    step.found = users.length; step.status = "completed";
    await finish((state, c) => mapGithubCandidates(users, c, step.query, state.candidates, effectiveWeights(c.scoringWeights, state.skills)));
    if (step.providerRunId) await repo.settle(step.providerRunId, true);
    return;
  }

  if (step.source === "StackOverflow") {
    let leads: WebLead[];
    try {
      if (!providers.stackOverflow) throw new Error("unavailable");
      step.providerRunId ??= await repo.reserve(step.source, `campaign:${job.id}:stackoverflow`, job.campaign_id);
      await repo.bind(job, token, steps);
      currentCampaign(await repo.readWorkspace(), job);
      leads = await providers.stackOverflow(clearance.clearance, step.query, step.limit, AbortSignal.timeout(45_000));
    } catch {
      step.status = "failed"; step.error = "Stack Overflow search failed or its daily quota was reached. Retry with a new run later.";
      if (step.providerRunId) await repo.settle(step.providerRunId, false);
      await finish(); return;
    }
    step.found = leads.length; step.status = "completed";
    await finish((state, c) => {
      const mapped = mapWebSearchCandidates(leads, c, step.query, "Stack Overflow", state.candidates, effectiveWeights(c.scoringWeights, state.skills));
      const ranked = [...mapped.accepted].sort(compareForOutreach);
      mapped.accepted = ranked.slice(0, step.limit);
      for (const extra of ranked.slice(step.limit)) mapped.skipped.push({ name: extra.name, reason: "Beyond the requested number of profiles" });
      return mapped;
    });
    if (step.providerRunId) await repo.settle(step.providerRunId, true);
    return;
  }

  if (step.source === "WebSearch") {
    // Valid profiles an earlier paid search returned beyond its number. When
    // they cover this run's number, no search is paid for (cost per
    // candidate, owner 2026-12-10); otherwise they join the new results.
    const held = usableReserve(await repo.readReserve?.(job).catch(() => []) ?? [], now)
      .flatMap((hit) => { const url = canonicalLinkedInProfileUrl(hit.url); return url ? [{ ...hit, url }] : []; });
    const coverage = (state: WorkspaceState, c: Campaign) =>
      mapWebSearchCandidates(held.map((hit) => extractLead(hit, "LinkedIn")), c, step.query, "LinkedIn", state.candidates,
        effectiveWeights(c.scoringWeights, state.skills)).accepted.length;
    if (held.length > 0 && coverage(ws.state, campaign) >= step.limit) {
      step.found = 0; step.status = "completed";
      await finish((state, c) => keepRequested(state, c, [], held));
      await repo.dropOlderReserves?.(job).catch(() => undefined);
      return;
    }
    try {
      step.providerRunId = await repo.reserve(step.source, `campaign:${job.id}:websearch`, job.campaign_id);
    } catch {
      step.status = "failed"; step.error = "The workspace daily sourcing quota is reached or unavailable."; await finish(); return;
    }
    // Live progress (owner 2026-12-07: "0 profiles" for minutes): saved on
    // the step as the streamed answer comes in, at most every 2 s, each
    // save after the previous one, all done before the results are saved.
    step.progress = { searches: 0, planned: 0, seen: 0, startedAt: new Date().toISOString() };
    await repo.bind(job, token, steps);
    let saving: Promise<void> = Promise.resolve();
    let savedAt = 0;
    const onProgress = (p: { searches: number; planned: number; seen: number }) => {
      step.progress = { ...step.progress!, ...p };
      if (Date.now() - savedAt < 2_000) return;
      savedAt = Date.now();
      saving = saving.then(() => repo.bind(job, token, steps)).catch(() => undefined);
    };
    let outcome: Awaited<ReturnType<UnifiedProviders["webSearch"]>>;
    try {
      const latest = await repo.readWorkspace();
      outcome = await providers.webSearch(clearance.clearance, step.query, step.limit, currentCampaign(latest, job), AbortSignal.timeout(180_000),
        previousWebSearchRuns(latest.state.candidates, job.campaign_id), onProgress);
    } catch {
      outcome = { ok: false, error: "Web search failed. Check the Anthropic key in Settings and start a new run." };
    }
    await saving;
    if (!outcome.ok) {
      step.status = "failed"; step.error = outcome.error;
      await finish(); await repo.settle(step.providerRunId, false); return;
    }
    // The adapter keeps only LinkedIn profile URLs; recheck here so no other
    // scheme or host can ever become a candidate's profile link.
    const hits = outcome.hits.flatMap((hit) => {
      const url = canonicalLinkedInProfileUrl(hit.url);
      return url ? [{ ...hit, url }] : [];
    });
    const unsafe = outcome.hits.length - hits.length;
    step.found = outcome.hits.length; step.status = "completed";
    await finish((state, c) => {
      const mapped = keepRequested(state, c, hits, held);
      for (let i = 0; i < unsafe; i++) mapped.skipped.push({ name: "", reason: "Not a LinkedIn profile URL" });
      return mapped;
    });
    await repo.settle(step.providerRunId, true);
    await repo.dropOlderReserves?.(job).catch(() => undefined);
    return;
  }

  /** New results and the reserve mapped together; the requested number is
   *  kept (profiles whose result shows the role before those to verify, then
   *  people looking for a job first) and the valid rest goes to the reserve. */
  function keepRequested(state: WorkspaceState, c: Campaign, fresh: SearchHit[], reserve: SearchHit[]): SourceResult {
    const weights = effectiveWeights(c.scoringWeights, state.skills);
    const freshUrls = new Set(fresh.map((h) => h.url));
    const older = reserve.filter((h) => !freshUrls.has(h.url));
    const byUrl = new Map<string, ReserveHit>([
      ...older.map((h) => [h.url, h as ReserveHit] as const),
      ...fresh.map((h) => [h.url, { ...h, foundAt: new Date(now).toISOString() }] as const),
    ]);
    const freshLeads = fresh.map((h) => extractLead(h, "LinkedIn"));
    const mapped = mapWebSearchCandidates([...freshLeads, ...older.map((h) => extractLead(h, "LinkedIn"))], c, step.query, "LinkedIn", state.candidates, weights);
    // Only a new result refreshes a known profile; the reserve can be weeks old.
    mapped.updated = refreshKnownProfiles(state.candidates, freshLeads, c, weights);
    const ranked = [...mapped.accepted].sort(compareForOutreach);
    mapped.accepted = ranked.slice(0, step.limit);
    const olderUrls = new Set(older.map((h) => h.url));
    step.fromReserve = mapped.accepted.filter((cand) => olderUrls.has(cand.linkedinUrl)).length;
    step.reserve = ranked.slice(step.limit).flatMap((cand) => byUrl.get(cand.linkedinUrl) ?? []).slice(0, RESERVE_MAX);
    step.reserved = step.reserve.length;
    return mapped;
  }
}

export { jobStatus };
