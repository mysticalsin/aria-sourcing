/* ============================================================================
   Campaign autopilot (ADR 0002): the deterministic parts. No I/O, no React.

   - which candidates the agent may contact, and the best N of them;
   - the sourcing plan a nightly run uses (the reviewed strategy's queries);
   - the LinkedIn copy limits (an invitation note is 300 characters at most);
   - the outreach message the agent records in the workspace.

   Claude only writes the copy (src/lib/agents/server/draft.ts); who gets
   contacted is decided here, by the existing match score.
   ========================================================================== */

import type { Campaign, Candidate, OutreachMessage, SystemSettings, WorkspaceState } from "@/lib/types";
import type { GeneratedOutreach } from "@/lib/mock-ai";
import { newOutreachMessage } from "@/lib/mock-ai";
import { candidateDraftBlocker } from "@/lib/candidate-review";
import { isCandidateErasureTombstone } from "@/lib/candidate-privacy";
import { publicIdFromProfileUrl } from "@/lib/linkedin-profile-url";
import type { SourceChoice } from "@/lib/sourcing/unified-contract";
import { compareForOutreach } from "@/lib/sourcing/job-seeking";
import { defaultWebSearchQuery } from "@/lib/sourcing/linkedin-search-plan";

/** LinkedIn's limit for a connection-invitation note. */
export const INVITATION_NOTE_MAX = 300;

export interface AutopilotSettings {
  contactsPerRun: number;
  minScore: number;
  sourceLimit: number;
}

/** LinkedIn public ids the agent may contact, lower-cased. */
export type AgentAllowlist = ReadonlySet<string>;

/**
 * Parse AGENTS_LINKEDIN_ALLOWLIST: profile URLs or public ids, separated by
 * commas, spaces or new lines. Unset or blank means no restriction (null).
 * Set but with nothing valid in it means "nobody" (an empty set), so a typo
 * never opens the agent to every candidate.
 */
export function parseAgentAllowlist(raw: string | undefined): AgentAllowlist | null {
  if (raw === undefined || !raw.trim()) return null;
  const ids = raw
    .split(/[\s,;]+/)
    .filter(Boolean)
    .map((item) => publicIdFromProfileUrl(item.includes("linkedin.com") ? item : `https://www.linkedin.com/in/${item}`))
    .filter((id): id is string => Boolean(id))
    .map((id) => id.toLowerCase());
  return new Set(ids);
}

/** Why the agent must not contact this candidate, or null when it may.
 *  `allow`, when set, is the only profiles the agent may contact
 *  automatically (a safety net for demos and tests:
 *  AGENTS_LINKEDIN_ALLOWLIST); drafts for approval are not limited by it. */
export function agentContactBlocker(candidate: Candidate, campaign: Campaign | undefined, state: WorkspaceState, allow: AgentAllowlist | null = null): string | null {
  if (!campaign || candidate.campaignId !== campaign.id) return "Not in this campaign.";
  if (isCandidateErasureTombstone(candidate)) return "Erased.";
  const flags = candidate.complianceFlags;
  if (flags.anonymized || flags.doNotContact || flags.unsubscribed || flags.suppressed) return "Do not contact.";
  if (candidate.stage !== "Sourced") return "Already past Sourced.";
  if (candidate.outreachHistory.length > 0 || candidate.lastContactedAt) return "Already contacted.";
  if (state.outreach.some((m) => m.candidateId === candidate.id && m.status !== "Rejected")) return "Already has an outreach message.";
  const publicId = publicIdFromProfileUrl(candidate.linkedinUrl ?? "");
  if (!publicId) return "No LinkedIn profile URL.";
  if (allow && !allow.has(publicId.toLowerCase())) return "Outside the agent allowlist (AGENTS_LINKEDIN_ALLOWLIST).";
  return candidateDraftBlocker(candidate, campaign, "LinkedIn");
}

/**
 * The best eligible candidates of a campaign at or above the threshold,
 * skipping the ones the agent already picked: people whose profile says they
 * are looking for a job first, then open to offers, then the rest; highest
 * match score first within each group.
 */
export function pickTopCandidates(
  state: WorkspaceState,
  campaignId: string,
  options: { count: number; minScore: number; exclude?: ReadonlySet<string>; allow?: AgentAllowlist | null },
): Candidate[] {
  const campaign = state.campaigns.find((c) => c.id === campaignId);
  if (!campaign) return [];
  return state.candidates
    .filter((c) => c.campaignId === campaignId && !options.exclude?.has(c.id))
    .filter((c) => c.matchScore >= options.minScore)
    .filter((c) => agentContactBlocker(c, campaign, state, options.allow ?? null) === null)
    .sort((a, b) => compareForOutreach(a, b) || a.createdAt.localeCompare(b.createdAt))
    .slice(0, Math.max(0, options.count));
}

/**
 * The sources of a nightly run, from the campaign's reviewed strategy (the
 * same defaults the campaign page offers). LinkedIn via web search needs the
 * workspace's Anthropic key; GitHub needs a strategy query.
 */
export function autopilotSourcePlan(campaign: Campaign, options: { webSearch: boolean; limit: number }): SourceChoice[] {
  const plan: SourceChoice[] = [];
  const limit = Math.min(20, Math.max(1, Math.round(options.limit)));
  // The same first search the campaign page proposes (title, skill, place),
  // rebuilt from the current brief.
  const web = defaultWebSearchQuery(campaign.jobAnalysis) || campaign.jobAnalysis.title.trim().slice(0, 256);
  if (options.webSearch && web) plan.push({ source: "WebSearch", query: web, limit });
  const github = (campaign.sourcingStrategy.githubQueries[0]?.query ?? "").trim().slice(0, 256);
  if (github) plan.push({ source: "GitHub", query: github, limit });
  return plan;
}

/** Instruction added to the outreach prompt for each LinkedIn kind. */
export function linkedInCopyRule(kind: "message" | "invitation"): string {
  return kind === "invitation"
    ? `This is a LinkedIn connection-invitation note: at most 280 characters in total, no subject needed (write 'Subject: LinkedIn' anyway), no links, one short sentence on why you reach out and a soft ask to connect.`
    : "This is a LinkedIn direct message to a 1st-degree connection: no links, under 90 words.";
}

/**
 * Fit text into an invitation note: whole sentences first, then whole words,
 * never more than INVITATION_NOTE_MAX characters.
 */
export function fitInvitationNote(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= INVITATION_NOTE_MAX) return clean;
  const sentences = clean.match(/[^.!?]+[.!?]+/g) ?? [];
  let out = "";
  for (const sentence of sentences) {
    const next = `${out} ${sentence.trim()}`.trim();
    if (next.length > INVITATION_NOTE_MAX) break;
    out = next;
  }
  if (out.length >= 80) return out;
  const words = clean.split(" ");
  out = "";
  for (const word of words) {
    if (`${out} ${word}`.trim().length > INVITATION_NOTE_MAX - 1) break;
    out = `${out} ${word}`.trim();
  }
  return `${out}…`;
}

/**
 * The draft the autopilot prepares for a person's approval ("Find and
 * prepare messages", or an automatic contact that cannot be sent now). It
 * lands in the approval queue like any draft; approving it sends it from the
 * approver's LinkedIn (owner decision 2026-11-09).
 */
export function agentReviewMessage(input: {
  candidate: Candidate;
  campaign: Campaign;
  settings: SystemSettings;
  gen: GeneratedOutreach;
  draftedBy: "ai" | "template";
  id?: string;
}): OutreachMessage {
  const base = newOutreachMessage(input.candidate, input.campaign, { ...input.gen, channel: "LinkedIn" }, "Casual Professional", input.settings, 1);
  return { ...base, ...(input.id ? { id: input.id } : {}), status: "Needs Approval", approvedBy: null, draftedBy: input.draftedBy };
}

/**
 * The outreach message the agent records: LinkedIn, already approved by the
 * campaign owner's standing approval, waiting for the bridge to send it
 * ("Pending Manual Send" until the extension reports it sent).
 */
export function agentOutreachMessage(input: {
  candidate: Candidate;
  campaign: Campaign;
  settings: SystemSettings;
  gen: GeneratedOutreach;
  draftedBy: "ai" | "template";
  ownerName: string;
  id?: string;
}): OutreachMessage {
  const base = newOutreachMessage(input.candidate, input.campaign, { ...input.gen, channel: "LinkedIn" }, "Casual Professional", input.settings, 1);
  return {
    ...base,
    ...(input.id ? { id: input.id } : {}),
    status: "Pending Manual Send",
    approvedBy: `ARIA agent for ${input.ownerName}`.slice(0, 120),
    draftedBy: input.draftedBy,
  };
}
