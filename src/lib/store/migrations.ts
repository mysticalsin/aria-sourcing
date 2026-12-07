import { defaultIntegrations } from "../integrations";
import { buildSeedState, defaultSettings, seedInterviewers, STATE_VERSION } from "../seed";
import { isCandidateErasureTombstone } from "../candidate-privacy";
import { DEFAULT_SCORING_WEIGHTS, scoreCandidate } from "../scoring";
import { effectiveWeights } from "../skills";
import { jobSeekingField } from "../sourcing/job-seeking";
import { DEFAULT_STAR_THRESHOLDS, deriveLeadSource, deriveStarRating } from "../tania";
import type { Candidate, WorkspaceState } from "../types";
import { demoStateAllowsCandidatePersistence } from "./demo-persistence";

/** Browser key of the synthetic demo workspace. */
export const WORKSPACE_STORAGE_KEY = "aria-sourcing:v1";
/** Key used before the product was renamed; still read, removed on the next save. */
export const LEGACY_WORKSPACE_STORAGE_KEY = "hermes-sourcing:v1";

function forgetStoredWorkspace() {
  window.localStorage.removeItem(WORKSPACE_STORAGE_KEY);
  window.localStorage.removeItem(LEGACY_WORKSPACE_STORAGE_KEY);
}

/** Settings of the retired external agent runtime, still present in saved workspaces. */
type RetiredRuntimeSettings = {
  hermesLiveMode?: unknown;
  hermesApiUrl?: unknown;
  hermesApiKeyId?: unknown;
  hermesWebUrl?: unknown;
};

function withoutLegacyIntegrationAuthority(settings: WorkspaceState["settings"]): WorkspaceState["settings"] {
  const cleaned = { ...settings } as WorkspaceState["settings"] & { databricks?: unknown; dust?: unknown } & RetiredRuntimeSettings;
  delete cleaned.databricks;
  delete cleaned.dust;
  delete cleaned.hermesLiveMode;
  delete cleaned.hermesApiUrl;
  delete cleaned.hermesApiKeyId;
  delete cleaned.hermesWebUrl;
  return cleaned;
}

/** Fill in any fields added in recent STATE_VERSIONs without wiping existing data. */
export function migrateToCurrentVersion(parsed: WorkspaceState): WorkspaceState {
  const defs = defaultSettings();
  // STATE_VERSION 12 — the demo moved to Kimi (Kimi Code) via the server env key.
  // Blobs older than 12 have their model layer reset below so returning visitors
  // leave the previous Anthropic default (which would fall back to the mock).
  const preKimi = (parsed.version ?? 0) < 12;
  // STATE_VERSION 18 — the AI layer moved to Claude with one model tier per task.
  // Older blobs get the new model layer; a vault key already linked to a
  // provider is kept so an admin does not have to re-link it.
  const preClaude = (parsed.version ?? 0) < 18;
  const linkedKeys = new Map(
    (parsed.settings?.llmProviders ?? []).filter((p) => p.apiKeyId).map((p) => [p.id, p.apiKeyId]),
  );
  const claudeProviders = defs.llmProviders.map((p) =>
    linkedKeys.has(p.id) ? { ...p, apiKeyId: linkedKeys.get(p.id) } : p,
  );
  const resetModels = preKimi || preClaude;
  // STATE_VERSION 19 — brief extraction got its own task. A kept model layer
  // routes it to the saved Haiku model when there is one and no choice yet.
  const keptDefaults = parsed.settings?.defaultModels ?? defs.defaultModels ?? {};
  const hasHaiku = (parsed.settings?.savedModels ?? []).some((m) => m.id === "model_claude_haiku" && m.enabled);
  const defaultModels = resetModels
    ? defs.defaultModels
    : keptDefaults.extraction || !hasHaiku
      ? keptDefaults
      : { ...keptDefaults, extraction: "model_claude_haiku" };
  const starT = parsed.settings?.starRatingThresholds ?? DEFAULT_STAR_THRESHOLDS;
  // STATE_VERSION 22 — scoring model 2 (scoring.ts): every candidate of a
  // known campaign is rescored. A star rating that was derived from the old
  // score follows the new one; one a recruiter set by hand is kept.
  // STATE_VERSION 24 — scoring model 3: a "Role match" weight on every
  // campaign (its default when the campaign predates it), and every
  // candidate rescored again.
  const rescore = (parsed.version ?? 0) < 24;
  const campaigns = (parsed.campaigns ?? []).map((campaign) =>
    campaign.scoringWeights && (campaign.scoringWeights as Partial<typeof campaign.scoringWeights>).role === undefined
      ? { ...campaign, scoringWeights: { ...campaign.scoringWeights, role: DEFAULT_SCORING_WEIGHTS.role } }
      : campaign,
  );
  const campaignsById = new Map(campaigns.map((campaign) => [campaign.id, campaign]));
  const rescored = (c: Candidate): Candidate => {
    const campaign = campaignsById.get(c.campaignId);
    if (!rescore || !campaign?.jobAnalysis || !Array.isArray(c.techStack)) return c;
    const { score, breakdown } = scoreCandidate(c, campaign.jobAnalysis, effectiveWeights(campaign.scoringWeights, parsed.skills ?? []));
    const derivedBefore = c.starRating !== undefined && c.starRating === deriveStarRating(c.matchScore, starT);
    return { ...c, matchScore: score, matchBreakdown: breakdown, ...(derivedBefore ? { starRating: deriveStarRating(score, starT) } : {}) };
  };
  // STATE_VERSION 23 — job-seeking signal (sourcing/job-seeking.ts): read once
  // from the headline and search text already stored on each candidate.
  const backfillJobSeeking = (parsed.version ?? 0) < 23;
  const withJobSeeking = (c: Candidate): Candidate =>
    !backfillJobSeeking || c.jobSeeking || c.provenance === "synthetic"
      ? c
      : { ...c, ...jobSeekingField(`${c.currentTitle ?? ""} · ${c.currentCompany ?? ""} · ${c.recentActivity ?? ""}`) };
  return {
    ...parsed,
    version: STATE_VERSION,
    // D-2: fill every required root field that may be absent in older blobs.
    campaigns,
    // STATE_VERSION 13 — backfill the TAnIA layer (lead source + star rating) on
    // any candidate that predates it, without clobbering explicit values.
    // An erased candidate's tombstone must stay byte-for-byte what the erasure
    // wrote: the database refuses a workspace that changes it ("candidate
    // erasure tombstone blocks workspace reimport"). No migration touches it.
    candidates: (parsed.candidates ?? []).map((c) => {
      if (isCandidateErasureTombstone(c)) return c;
      const next = withJobSeeking(rescored(c));
      return {
        ...next,
        leadSource: next.leadSource ?? deriveLeadSource(next),
        starRating: next.starRating ?? deriveStarRating(next.matchScore, starT),
      };
    }),
    // STATE_VERSION 13 — inbound chatbox queue.
    chatboxSubmissions: parsed.chatboxSubmissions ?? [],
    outreach: parsed.outreach ?? [],
    replies: parsed.replies ?? [],
    bookings: parsed.bookings ?? [],
    wins: parsed.wins ?? [],
    reports: parsed.reports ?? [],
    // STATE_VERSION 20 — stored cards keep their usage history; cards no longer
    // in the catalogue (the removed roadmap placeholders) are dropped.
    // STATE_VERSION 21 — the same rule drops the retired Apify cards
    // (int_apify, int_enrichment; owner, 2026-11-06).
    integrations:
      parsed.integrations && parsed.integrations.length > 0
        ? parsed.integrations.filter((i) => defaultIntegrations().some((d) => d.id === i.id))
        : defaultIntegrations(),
    activities: parsed.activities ?? [],
    activeCampaignId: parsed.activeCampaignId ?? null,
    apiKeys: parsed.apiKeys ?? [],
    currentRole: parsed.currentRole ?? "admin",
    skills: parsed.skills ?? [],
    suppression: parsed.suppression ?? [],
    ledger: parsed.ledger ?? [],
    // Inbound-email dedup ledger — initialise on upgrade so re-sync after an
    // upgrade can't double-create replies for already-ingested messages.
    ingestedMessageIds: parsed.ingestedMessageIds ?? [],
    // STATE_VERSION 9 — per-agent chat threads.
    chats: parsed.chats ?? [],
    // STATE_VERSION 10 — per-agent memory.
    memory: parsed.memory ?? [],
    // STATE_VERSION 11 — schedules.
    schedules: parsed.schedules ?? [],
    // STATE_VERSION 14 — registered interviewer roster, replacing the hardcoded
    // mock-ai INTERVIEWERS list. Falls back to that same seed roster (not an
    // empty array) so a returning visitor's existing bookings keep matching a
    // real name in the round-robin instead of silently losing their interviewers.
    interviewers: parsed.interviewers ?? seedInterviewers(),
    settings: {
      ...withoutLegacyIntegrationAuthority(parsed.settings),
      llmProviders: resetModels ? claudeProviders : (parsed.settings.llmProviders ?? defs.llmProviders),
      savedModels: resetModels ? defs.savedModels : (parsed.settings.savedModels ?? defs.savedModels),
      tools: parsed.settings.tools ?? defs.tools,
      mcpServers: parsed.settings.mcpServers ?? defs.mcpServers,
      webResearch: parsed.settings.webResearch ?? defs.webResearch,
      defaultModels,
      // D-2: guardrails and notifications fills.
      guardrails: parsed.settings.guardrails ?? defs.guardrails,
      notifications: parsed.settings.notifications ?? defs.notifications,
      // STATE_VERSION 13 — Mantu Star Rating thresholds.
      starRatingThresholds: parsed.settings.starRatingThresholds ?? defs.starRatingThresholds,
    },
    seats: (parsed.seats ?? []).map((seat) => ({
      ...seat,
      providerId: seat.providerId,
      modelId: seat.modelId,
      toolIds: seat.toolIds,
    })),
  };
}

export function normalizeWorkspaceState(parsed: WorkspaceState): WorkspaceState {
  if (parsed.version !== STATE_VERSION) return migrateToCurrentVersion(parsed);
  return {
    ...parsed,
    wins: parsed.wins ?? [],
    settings: withoutLegacyIntegrationAuthority(parsed.settings),
  };
}

export function loadState(): WorkspaceState {
  if (typeof window === "undefined") return buildSeedState();
  try {
    const raw =
      window.localStorage.getItem(WORKSPACE_STORAGE_KEY) ?? window.localStorage.getItem(LEGACY_WORKSPACE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as WorkspaceState;
      if (parsed && parsed.version === STATE_VERSION) {
        const normalized = normalizeWorkspaceState(parsed);
        if (demoStateAllowsCandidatePersistence(normalized)) return normalized;
        forgetStoredWorkspace();
        return buildSeedState();
      }
      // Migrate ANY prior version rather than wiping all data — migrateToCurrentVersion
      // defensively defaults every field, so it can handle arbitrarily old blobs. Only
      // missing/corrupt/unparseable JSON or a non-numeric version falls through to reseed.
      if (parsed && typeof parsed.version === "number") {
        const normalized = normalizeWorkspaceState(parsed);
        if (demoStateAllowsCandidatePersistence(normalized)) return normalized;
        forgetStoredWorkspace();
        return buildSeedState();
      }
    }
  } catch {
    /* corrupt → reseed */
  }
  return buildSeedState();
}
