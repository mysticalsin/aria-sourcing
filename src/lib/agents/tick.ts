/* ============================================================================
   One tick of the agents runner (ADR 0002; product rules in
   .scratch/autopilot-product/spec.md). Pure orchestration over injected
   dependencies, so the decisions are testable without a database.

   A tick does, in order:
   1. follow-up (cheap): LinkedIn writes the owner's extension sent or
      refused, look-ups that came back, drafts the recruiter approved or
      rejected;
   2. stop searches that must not go on (autopilot turned off, workspace
      paused by an admin, owner lost the right to source);
   3. at most ONE contact: the oldest pick that is ready is drafted for the
      recruiter's approval, or (automatic mode) looked up, drafted and
      queued in the owner's outbox;
   4. otherwise at most ONE sourcing step: advance a campaign's durable run,
      wait for its full profile reads, close it and pick the best
      candidates, or start a run that is due.
   The runner calls again at once while `more` is true, then sleeps.

   Reliability: an error is caught per contact and per campaign, so one
   failing row never blocks the others; contacts retry three times, campaigns
   back off. Conditions about the owner or the server (bridge off, LinkedIn
   not paired, automatic sending not allowed, a look-up that never comes back)
   never burn a pick: the message waits for approval instead.

   Nothing here sends: the owner's extension does, from their browser, under
   the bridge's pacing and caps, and only in automatic mode.
   ========================================================================== */

import type { Campaign, Candidate, OutreachMessage, WorkspaceState } from "@/lib/types";
import type { AgentDraft } from "./server/draft";
import type { CampaignSourcingJob, SourceChoice } from "@/lib/sourcing/unified-contract";
import { agentContactBlocker, agentOutreachMessage, agentReviewMessage, autopilotSourcePlan, pickTopCandidates } from "./autopilot";
import {
  CAMPAIGN_NOT_READY,
  CONTACT_MAX_ATTEMPTS,
  DEFAULT_POLICY,
  LOOKUP_TIMEOUT_MS,
  READS_WAIT_MS,
  RUN_MAX_FAILURES,
  autopilotDue,
  pendingApprovalCap,
  retryDelayMs,
  type AgentContactState,
  type AutopilotMode,
  type AutopilotSchedule,
  type WorkspacePolicy,
} from "./autopilot-model";
import { recordLinkedInSent, makeActivity, withActivity } from "@/lib/store/workspace-transitions";
import { campaignAllowsLiveSourcing } from "@/lib/sourcing/campaign-lifecycle";
import { evaluateNeedReadiness } from "@/lib/needs/readiness";
import { genId } from "@/lib/utils";
import { publicIdFromProfileUrl } from "@/lib/linkedin-profile-url";

export interface AutopilotRow {
  id: string;
  workspace_id: string;
  campaign_id: string;
  owner_id: string;
  enabled: boolean;
  mode: AutopilotMode;
  schedule: AutopilotSchedule;
  run_hour: number;
  timezone: string;
  source_limit: number;
  contacts_per_run: number;
  min_score: number;
  last_source_at: string | null;
  last_contact_at: string | null;
  failures: number;
  last_error: string | null;
  last_error_at: string | null;
}

export interface MissionRow {
  id: string;
  workspace_id: string;
  campaign_id: string;
  on_behalf_of: string;
  kind: "source" | "contact";
  status: "running" | "completed" | "partial" | "failed" | "skipped" | "stopped";
  sourcing_job_id: string | null;
  summary: string | null;
  started_at: string;
  added: number;
  reads_until: string | null;
}

export type AgentOutreachState = AgentContactState;
export interface AgentOutreachRow {
  id: string;
  workspace_id: string;
  campaign_id: string;
  candidate_id: string;
  owner_id: string;
  mission_id: string | null;
  message_id: string | null;
  state: AgentOutreachState;
  mode: "review" | "auto";
  kind: "message" | "invitation" | null;
  outbox_id: string | null;
  score: number | null;
  reason: string | null;
  attempts: number;
  retry_at: string | null;
  queued_at: string | null;
  created_at: string;
  updated_at: string;
}

export type Relationship = "unknown" | "connected" | "pending" | "none" | "not_found";
export type ContactLookup =
  | { ok: true; relationship: Relationship; lookupError: string | null }
  | { ok: false; reason: string };
export type QueueOutcome = { ok: true; outboxId: string } | { ok: false; reason: string };
export interface OutboxStatus {
  status: "queued" | "resolving" | "sending" | "sent" | "failed" | "unknown" | "cancelled";
  error: string | null;
  sentAt: string | null;
}
export type AgentScope = "source" | "draft" | "queue_linkedin";

export type NewOutreachRow = Pick<AgentOutreachRow, "workspace_id" | "campaign_id" | "candidate_id" | "owner_id" | "mission_id" | "state" | "mode" | "score">;

export interface TickDeps {
  now(): Date;
  /** Every autopilot, on or off (a turned-off one may still have a search to stop). */
  autopilots(): Promise<AutopilotRow[]>;
  /** The admins' policy per workspace; a workspace without a row is absent (defaults: off). */
  policies(workspaceIds: string[]): Promise<Map<string, WorkspacePolicy>>;
  updateAutopilot(row: AutopilotRow, patch: Partial<AutopilotRow>): Promise<void>;
  authority(workspaceId: string, userId: string, scope: AgentScope): Promise<{ ok: boolean; reason?: string; name: string }>;
  readState(workspaceId: string): Promise<WorkspaceState>;
  mutateState(workspaceId: string, change: (state: WorkspaceState) => WorkspaceState | null): Promise<WorkspaceState | null>;
  sourcing: {
    /** Web search configured and within the workspace caps and the owner's AI quota. */
    webSearchReady(state: WorkspaceState, row: AutopilotRow): boolean | Promise<boolean>;
    activeJob(row: AutopilotRow): Promise<CampaignSourcingJob | null>;
    job(workspaceId: string, id: string): Promise<CampaignSourcingJob | null>;
    start(row: AutopilotRow, campaign: Campaign, plan: SourceChoice[]): Promise<{ ok: true; job: CampaignSourcingJob } | { ok: false; reason: string }>;
    advance(row: AutopilotRow, job: CampaignSourcingJob): Promise<void>;
    /** Close an active run nobody is advancing right now; false when it is claimed. */
    close(job: CampaignSourcingJob, reason: string): Promise<boolean>;
    /** Queue the run's LinkedIn profiles for the owner's full reads; null when
     *  the owner has no paired extension or the bridge is off. */
    queueReads(row: AutopilotRow, job: CampaignSourcingJob): Promise<number | null>;
    /** The owner's reads of this campaign still waiting or in progress. */
    readsPending(row: AutopilotRow): Promise<number>;
  };
  missions: {
    /** Running searches of every workspace. */
    running(): Promise<MissionRow[]>;
    create(row: AutopilotRow, mission: Pick<MissionRow, "kind" | "status"> & Partial<Pick<MissionRow, "sourcing_job_id" | "summary">>): Promise<MissionRow>;
    finish(mission: MissionRow, status: MissionRow["status"], summary: string, added?: number): Promise<void>;
    waitForReads(mission: MissionRow, until: string): Promise<void>;
  };
  outreach: {
    /** Rows the agent still works on: selected, awaiting_lookup, drafted, approved, queued. */
    open(): Promise<AgentOutreachRow[]>;
    pickedCandidates(row: AutopilotRow): Promise<Set<string>>;
    insert(rows: NewOutreachRow[]): Promise<void>;
    update(row: AgentOutreachRow, patch: Partial<AgentOutreachRow>): Promise<void>;
    /** Automatic contacts this owner queued since `since`, every campaign. */
    queuedSince(workspaceId: string, ownerId: string, since: string): Promise<number>;
  };
  linkedin: {
    enabled(): boolean;
    /** AGENTS_LINKEDIN_ALLOWLIST: when set, the only profiles the agent may contact automatically. */
    allowlist?: ReadonlySet<string> | null;
    hasAccount(workspaceId: string, ownerId: string): Promise<boolean>;
    /** Where the candidate stands with the owner; asks the extension for a look-up when unknown. */
    contact(workspaceId: string, ownerId: string, candidateId: string): Promise<ContactLookup>;
    /** The relationship already known, without asking for a look-up (null: not known). */
    known(workspaceId: string, ownerId: string, candidateId: string): Promise<Relationship | null>;
    queue(row: AgentOutreachRow, kind: "message" | "invitation", body: string): Promise<QueueOutcome>;
    outbox(row: AgentOutreachRow): Promise<OutboxStatus | null>;
    /** Cancel the row's queued write if it has not started sending; true when it will not leave. */
    cancel(row: AgentOutreachRow): Promise<boolean>;
  };
  /** `ownerId`: the autopilot's owner, whose AI quota applies to the draft. */
  draft(input: { workspaceId: string; state: WorkspaceState; candidateId: string; kind: "message" | "invitation"; ownerId: string }): Promise<AgentDraft | null>;
}

export interface TickResult {
  action: "idle" | "contact" | "source-start" | "source-advance" | "source-reading" | "source-finished" | "source-skipped" | "source-stopped";
  detail?: string;
  followUps: number;
  more: boolean;
}

export interface TickOptions {
  /** Follow the drafts waiting for approval this tick (reads each workspace once). */
  reviews?: boolean;
}

const short = (text: string, max = 300) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : "Unexpected error.").slice(0, 200);

function campaignReady(campaign: Campaign | undefined): campaign is Campaign {
  return Boolean(campaign && campaignAllowsLiveSourcing(campaign.status) && evaluateNeedReadiness(campaign.jobAnalysis).ready);
}

function due(row: AutopilotRow, now: Date): boolean {
  return autopilotDue({ schedule: row.schedule, runHour: row.run_hour, timezone: row.timezone, lastSourceAt: row.last_source_at }, now);
}

interface Context {
  deps: TickDeps;
  now: Date;
  pilots: AutopilotRow[];
  policy(workspaceId: string): WorkspacePolicy;
  pilot(workspaceId: string, campaignId: string): AutopilotRow | undefined;
  /** On, and its workspace allows autopilots. */
  live(pilot: AutopilotRow | undefined): boolean;
}

/* ---- 1. follow-up ---------------------------------------------------------- */

/** Automatic sending still holds for this row: workspace policy, autopilot on in automatic mode, same owner. */
function automaticStillAllowed(ctx: Context, row: AgentOutreachRow): boolean {
  const policy = ctx.policy(row.workspace_id);
  const pilot = ctx.pilot(row.workspace_id, row.campaign_id);
  return policy.autopilotEnabled && policy.autoSendAllowed && Boolean(pilot && pilot.enabled && pilot.mode === "auto" && pilot.owner_id === row.owner_id);
}

async function followUp(ctx: Context, row: AgentOutreachRow): Promise<boolean> {
  const { deps, now } = ctx;
  if (row.state === "queued" && row.outbox_id) {
    const item = await deps.linkedin.outbox(row);
    if (!item) {
      await deps.outreach.update(row, { state: "failed", reason: "The LinkedIn write is gone from the owner's outbox." });
      return true;
    }
    // The kill switch, enforced on every tick: a write still waiting whose
    // permission is gone (turned off, paused, automatic sending disallowed)
    // never leaves; its message goes back to approval.
    if ((item.status === "queued" || item.status === "resolving") && !automaticStillAllowed(ctx, row) && (await deps.linkedin.cancel(row))) {
      await deps.mutateState(row.workspace_id, (state) => {
        const message = state.outreach.find((m) => m.id === row.message_id);
        if (!message || message.status !== "Pending Manual Send") return null;
        return { ...state, outreach: state.outreach.map((m) => (m.id === message.id ? { ...m, status: "Needs Approval" as const, approvedBy: null } : m)) };
      });
      await deps.outreach.update(row, { state: "drafted", mode: "review", outbox_id: null, reason: "Cancelled before it left LinkedIn: the message waits for your approval." });
      return true;
    }
    if (item.status === "sent") {
      const owner = await deps.authority(row.workspace_id, row.owner_id, "draft");
      const what = row.kind === "invitation" ? "invitation" : "message";
      await deps.mutateState(row.workspace_id, (state) => {
        const message = state.outreach.find((m) => m.id === row.message_id);
        if (!message || message.status !== "Pending Manual Send") return null;
        const candidate = state.candidates.find((c) => c.id === row.candidate_id);
        return recordLinkedInSent(state, message.id, item.sentAt ?? now.toISOString(), {
          reason: `Sent on LinkedIn by ARIA's autopilot for ${owner.name}.`,
          notes: `ARIA's autopilot sent this LinkedIn ${what} from ${owner.name}'s account, under the campaign's standing approval.`,
          title: `LinkedIn ${what} sent by the autopilot: ${candidate?.name ?? "candidate"}`,
        });
      });
      await deps.outreach.update(row, { state: "sent", reason: null });
      return true;
    }
    if (item.status === "failed" || item.status === "cancelled" || item.status === "unknown") {
      const reason = item.status === "unknown"
        ? "LinkedIn did not confirm the send; it is never retried automatically."
        : `LinkedIn ${item.status}${item.error ? `: ${item.error}` : ""}`;
      await deps.outreach.update(row, { state: "failed", reason: short(reason) });
      return true;
    }
    return false;
  }
  if (row.state === "awaiting_lookup") {
    const contact = await deps.linkedin.contact(row.workspace_id, row.owner_id, row.candidate_id);
    if (!contact.ok) {
      await deps.outreach.update(row, { state: "skipped", reason: short(contact.reason) });
      return true;
    }
    if (contact.lookupError) {
      await deps.outreach.update(row, { state: "failed", reason: short(`LinkedIn look-up failed: ${contact.lookupError}`) });
      return true;
    }
    if (contact.relationship !== "unknown") {
      await deps.outreach.update(row, { state: "selected", retry_at: null });
      return true;
    }
    if (now.getTime() - Date.parse(row.updated_at) > LOOKUP_TIMEOUT_MS) {
      // The owner's browser did not answer for days: never burn the pick,
      // prepare the message for approval instead.
      await deps.outreach.update(row, {
        state: "selected", mode: "review", retry_at: null,
        reason: "Your browser with the ARIA extension did not check this LinkedIn profile in 3 days: the message waits for your approval.",
      });
      return true;
    }
  }
  return false;
}

/** Drafts waiting for the recruiter: approved, sent, rejected or deleted. One
 *  workspace read per workspace. */
async function followReviews(ctx: Context, rows: AgentOutreachRow[]): Promise<number> {
  let changed = 0;
  const byWorkspace = new Map<string, AgentOutreachRow[]>();
  for (const row of rows) byWorkspace.set(row.workspace_id, [...(byWorkspace.get(row.workspace_id) ?? []), row]);
  for (const [workspaceId, group] of byWorkspace) {
    try {
      const state = await ctx.deps.readState(workspaceId);
      for (const row of group) {
        const message = row.message_id ? state.outreach.find((m) => m.id === row.message_id) : undefined;
        const next: Partial<AgentOutreachRow> | null = !message
          ? { state: "skipped", reason: "The draft was deleted." }
          : message.status === "Rejected"
            ? { state: "rejected", reason: null }
            : message.status === "Scheduled" || message.sentAt
              ? { state: "sent", reason: null }
              : (message.status === "Approved" || message.status === "Pending Manual Send") && row.state !== "approved"
                ? { state: "approved", reason: null }
                : null;
        if (next) {
          await ctx.deps.outreach.update(row, next);
          changed++;
        }
      }
    } catch (cause) {
      console.error("[agents] review follow-up failed", errorText(cause));
    }
  }
  return changed;
}

/* ---- 2. stop a search ------------------------------------------------------ */

async function stopRun(ctx: Context, mission: MissionRow, reason: string): Promise<boolean> {
  const job = mission.sourcing_job_id ? await ctx.deps.sourcing.job(mission.workspace_id, mission.sourcing_job_id) : null;
  if (job && job.status === "active" && !(await ctx.deps.sourcing.close(job, reason))) return false;
  const added = job ? job.steps.reduce((n, s) => n + s.added, 0) : mission.added;
  await ctx.deps.missions.finish(mission, "stopped", `${reason} ${added} candidate${added === 1 ? "" : "s"} added before it stopped.`, added);
  return true;
}

/* ---- 3. one contact ---------------------------------------------------------- */

interface ContactInput {
  row: AgentOutreachRow;
  pilot: AutopilotRow;
  state: WorkspaceState;
  campaign: Campaign;
  candidate: Candidate;
  drafted: OutreachMessage | undefined;
  ownerName: string;
}

/** The message goes to the approval queue (prepare mode, or automatic mode
 *  that cannot send now). `note` says why an automatic contact waits. */
async function prepareForApproval(ctx: Context, input: ContactInput, note: string | null): Promise<string> {
  const { deps } = ctx;
  const { row, campaign, candidate, drafted, ownerName } = input;
  if (drafted) {
    // Drafted earlier for an automatic send: it now needs a person's approval.
    if (drafted.status === "Pending Manual Send" && (drafted.approvedBy ?? "").startsWith("ARIA agent for")) {
      await deps.mutateState(row.workspace_id, (latest) => {
        const m = latest.outreach.find((x) => x.id === drafted.id);
        if (!m || m.status !== "Pending Manual Send") return null;
        return { ...latest, outreach: latest.outreach.map((x) => (x.id === m.id ? { ...x, status: "Needs Approval" as const, approvedBy: null } : x)) };
      });
    }
    await deps.outreach.update(row, { state: "drafted", mode: "review", reason: note, retry_at: null });
    return "waiting for approval";
  }
  const blocker = agentContactBlocker(input.candidate, campaign, input.state);
  if (blocker) {
    await deps.outreach.update(row, { state: "skipped", reason: blocker });
    return `skipped: ${blocker}`;
  }
  // A connection gets a message; anyone else a note short enough to go out
  // as an invitation (approval tries the message first, then invites).
  const known = deps.linkedin.enabled() ? await deps.linkedin.known(row.workspace_id, row.owner_id, candidate.id).catch(() => null) : null;
  const kind = known === "connected" ? "message" : "invitation";
  const draft = await deps.draft({ workspaceId: row.workspace_id, state: input.state, candidateId: candidate.id, kind, ownerId: row.owner_id });
  if (!draft) {
    await deps.outreach.update(row, { state: "skipped", reason: "No draft could be written." });
    return "skipped: no draft";
  }
  const messageId = genId("msg");
  // Record the id first: a crash after the workspace write reuses this draft.
  await deps.outreach.update(row, { message_id: messageId, kind });
  const saved = await deps.mutateState(row.workspace_id, (latest) => {
    const c = latest.candidates.find((x) => x.id === candidate.id);
    const camp = latest.campaigns.find((x) => x.id === campaign.id);
    if (!c || !camp || agentContactBlocker(c, camp, latest)) return null;
    const message = agentReviewMessage({ candidate: c, campaign: camp, settings: latest.settings, gen: draft.gen, draftedBy: draft.draftedBy, id: messageId });
    return withActivity(
      { ...latest, outreach: [message, ...latest.outreach] },
      makeActivity({
        type: "outreach",
        title: `Autopilot prepared a LinkedIn message: ${c.name}`,
        notes: `Match score ${c.matchScore}. ${draft.draftedBy === "ai" ? "Written by Claude" : "Template copy"} for ${ownerName}; it waits for approval, and approving sends it from your LinkedIn.${note ? ` ${note}` : ""}`,
        outcome: "Needs Approval",
        campaignId: camp.id,
        linkedEntityType: "candidate",
        linkedEntityId: c.id,
      }),
      camp.id,
    );
  });
  if (!saved) {
    await deps.outreach.update(row, { state: "skipped", reason: "The candidate changed before the draft was saved." });
    return "skipped: changed";
  }
  await deps.outreach.update(row, { state: "drafted", mode: "review", reason: note, retry_at: null });
  return "prepared for approval";
}

/** Why an automatic contact cannot be sent right now (it waits for approval
 *  instead), or null when it can. */
async function automaticBlock(ctx: Context, row: AgentOutreachRow, candidate: Candidate): Promise<string | null> {
  const { deps } = ctx;
  if (!ctx.policy(row.workspace_id).autoSendAllowed) return "Automatic sending is off for the workspace: the message waits for your approval.";
  const queue = await deps.authority(row.workspace_id, row.owner_id, "queue_linkedin");
  if (!queue.ok) return `${queue.reason ?? "Automatic sending is not allowed."} The message waits for your approval.`;
  if (!deps.linkedin.enabled()) return "The LinkedIn bridge is off on this server: the message waits for your approval.";
  if (!(await deps.linkedin.hasAccount(row.workspace_id, row.owner_id))) return "Your LinkedIn is not connected in ARIA: the message waits for your approval.";
  const allow = deps.linkedin.allowlist ?? null;
  const publicId = publicIdFromProfileUrl(candidate.linkedinUrl ?? "")?.toLowerCase() ?? "";
  if (allow && !allow.has(publicId)) return "Outside the server's allowlist for automatic contacts (AGENTS_LINKEDIN_ALLOWLIST): the message waits for your approval.";
  return null;
}

async function contactOne(ctx: Context, row: AgentOutreachRow, pilot: AutopilotRow): Promise<string> {
  const { deps, now } = ctx;
  if (!pilot.enabled || pilot.mode === "source" || pilot.owner_id !== row.owner_id) {
    await deps.outreach.update(row, { state: "skipped", reason: "The campaign's autopilot no longer contacts candidates." });
    return "skipped: autopilot off";
  }
  const auth = await deps.authority(row.workspace_id, row.owner_id, "draft");
  if (!auth.ok) {
    await deps.outreach.update(row, { state: "skipped", reason: short(auth.reason ?? "Not allowed.") });
    return `skipped: ${auth.reason}`;
  }
  const state = await deps.readState(row.workspace_id);
  const campaign = state.campaigns.find((c) => c.id === row.campaign_id);
  const candidate = state.candidates.find((c) => c.id === row.candidate_id);
  if (!candidate || !campaign) {
    await deps.outreach.update(row, { state: "skipped", reason: "Candidate or campaign no longer exists." });
    return "skipped: gone";
  }
  if (!campaignReady(campaign)) {
    await deps.outreach.update(row, { state: "skipped", reason: "The campaign is no longer in Sourcing or Outreach." });
    return "skipped: campaign closed";
  }
  const drafted = row.message_id ? state.outreach.find((m) => m.id === row.message_id) : undefined;
  const input: ContactInput = { row, pilot, state, campaign, candidate, drafted, ownerName: auth.name };

  const automatic = row.mode === "auto" && pilot.mode === "auto";
  // An automatic pick that fell back to approval keeps saying why.
  const fallback = pilot.mode === "auto" && row.reason && !row.reason.startsWith("Will try again") ? row.reason : null;
  if (!automatic) return prepareForApproval(ctx, input, fallback);
  const block = await automaticBlock(ctx, row, candidate);
  if (block) return prepareForApproval(ctx, input, block);

  if (!drafted) {
    const blocker = agentContactBlocker(candidate, campaign, state);
    if (blocker) {
      await deps.outreach.update(row, { state: "skipped", reason: blocker });
      return `skipped: ${blocker}`;
    }
  }
  const policy = ctx.policy(row.workspace_id);
  const since = new Date(now.getTime() - 24 * 3600_000).toISOString();
  if ((await deps.outreach.queuedSince(row.workspace_id, row.owner_id, since)) >= policy.dailyContactCap) {
    await deps.outreach.update(row, {
      retry_at: new Date(now.getTime() + 3600_000).toISOString(),
      reason: `Daily limit of ${policy.dailyContactCap} automatic contacts reached; it continues later.`,
    });
    return "waiting: daily limit";
  }

  const contact = await deps.linkedin.contact(row.workspace_id, row.owner_id, row.candidate_id);
  if (!contact.ok) {
    await deps.outreach.update(row, { state: "skipped", reason: short(contact.reason) });
    return `skipped: ${contact.reason}`;
  }
  if (contact.relationship === "unknown") {
    await deps.outreach.update(row, { state: "awaiting_lookup", retry_at: null });
    return "waiting for the LinkedIn look-up";
  }
  if (contact.relationship === "pending" || contact.relationship === "not_found") {
    const reason = contact.relationship === "pending" ? "An invitation is already pending." : "LinkedIn does not know this profile.";
    await deps.outreach.update(row, { state: "skipped", reason });
    return `skipped: ${reason}`;
  }
  const kind = contact.relationship === "connected" ? "message" : "invitation";

  let body = drafted?.body;
  if (!drafted) {
    const draft = await deps.draft({ workspaceId: row.workspace_id, state, candidateId: candidate.id, kind, ownerId: row.owner_id });
    if (!draft) {
      await deps.outreach.update(row, { state: "skipped", reason: "No draft could be written." });
      return "skipped: no draft";
    }
    const messageId = genId("msg");
    // Record the id first: a crash after the workspace write reuses this draft.
    await deps.outreach.update(row, { message_id: messageId, kind });
    const saved = await deps.mutateState(row.workspace_id, (latest) => {
      const c = latest.candidates.find((x) => x.id === candidate.id);
      const camp = latest.campaigns.find((x) => x.id === campaign.id);
      if (!c || !camp || agentContactBlocker(c, camp, latest)) return null;
      const message = agentOutreachMessage({ candidate: c, campaign: camp, settings: latest.settings, gen: draft.gen, draftedBy: draft.draftedBy, ownerName: auth.name, id: messageId });
      return withActivity(
        { ...latest, outreach: [message, ...latest.outreach] },
        makeActivity({
          type: "outreach",
          title: `Autopilot queued a LinkedIn ${kind}: ${c.name}`,
          notes: `Match score ${c.matchScore}. ${draft.draftedBy === "ai" ? "Written by Claude" : "Template copy"}, sent from ${auth.name}'s LinkedIn under the campaign's standing approval.`,
          outcome: "Pending Manual Send",
          campaignId: camp.id,
          linkedEntityType: "candidate",
          linkedEntityId: c.id,
        }),
        camp.id,
      );
    });
    if (!saved) {
      await deps.outreach.update(row, { state: "skipped", reason: "The candidate changed before the draft was saved." });
      return "skipped: changed";
    }
    body = draft.gen.body;
  }

  const queued = await deps.linkedin.queue({ ...row, kind }, kind, body ?? "");
  // A refusal here is about this write (approval withdrawn a moment ago, the
  // outbox full or unavailable): retried, then reported.
  if (!queued.ok) throw new Error(queued.reason);
  await deps.outreach.update(row, { state: "queued", kind, outbox_id: queued.outboxId, queued_at: now.toISOString(), reason: null, retry_at: null });
  return `queued ${kind}`;
}

/** contactOne, with its errors kept to this row: retried with back-off, then failed. */
async function contactSafely(ctx: Context, row: AgentOutreachRow, pilot: AutopilotRow): Promise<string> {
  try {
    return await contactOne(ctx, row, pilot);
  } catch (cause) {
    const attempts = (row.attempts ?? 0) + 1;
    const message = errorText(cause);
    console.error("[agents] contact failed", message);
    if (attempts >= CONTACT_MAX_ATTEMPTS) {
      await ctx.deps.outreach.update(row, { attempts, state: "failed", reason: short(`Failed ${attempts} times: ${message}`) });
      return `failed: ${message}`;
    }
    await ctx.deps.outreach.update(row, {
      attempts,
      retry_at: new Date(ctx.now.getTime() + retryDelayMs(attempts)).toISOString(),
      reason: short(`Will try again: ${message}`),
    });
    return `retry later: ${message}`;
  }
}

/* ---- 4. one sourcing step ------------------------------------------------------ */

async function selectContacts(ctx: Context, pilot: AutopilotRow, open: AgentOutreachRow[]): Promise<void> {
  const { deps } = ctx;
  if (pilot.mode === "source") return;
  const waiting = open.filter((r) => r.workspace_id === pilot.workspace_id && r.campaign_id === pilot.campaign_id && r.state === "drafted").length;
  const mission = await deps.missions.create(pilot, { kind: "contact", status: "running" });
  if (waiting >= pendingApprovalCap(pilot.contacts_per_run)) {
    await deps.missions.finish(mission, "skipped", `${waiting} messages still wait for your approval: no new picks until you review them.`);
    await deps.updateAutopilot(pilot, { last_contact_at: deps.now().toISOString() });
    return;
  }
  const state = await deps.readState(pilot.workspace_id);
  const picked = await deps.outreach.pickedCandidates(pilot);
  // The allowlist limits automatic sends only: a person approves every draft.
  const allow = pilot.mode === "auto" && ctx.policy(pilot.workspace_id).autoSendAllowed ? deps.linkedin.allowlist ?? null : null;
  const top = pickTopCandidates(state, pilot.campaign_id, { count: pilot.contacts_per_run, minScore: pilot.min_score, exclude: picked, allow });
  if (top.length) {
    await deps.outreach.insert(top.map((c) => ({
      workspace_id: pilot.workspace_id, campaign_id: pilot.campaign_id, candidate_id: c.id, owner_id: pilot.owner_id,
      mission_id: mission.id, state: "selected" as const, mode: pilot.mode === "auto" ? "auto" as const : "review" as const, score: Math.round(c.matchScore),
    })));
  }
  const summary = top.length
    ? `Picked ${top.length} candidate${top.length > 1 ? "s" : ""} (score${top.length > 1 ? "s" : ""} ${top.map((c) => Math.round(c.matchScore)).join(", ")}).`
    : `No new candidate at or above score ${pilot.min_score} to contact.`;
  await deps.missions.finish(mission, top.length ? "completed" : "skipped", summary);
  await deps.updateAutopilot(pilot, { last_contact_at: deps.now().toISOString() });
}

async function sourcingStep(ctx: Context, pilot: AutopilotRow, running: MissionRow | undefined, open: AgentOutreachRow[]): Promise<TickResult["action"] | null> {
  const { deps, now } = ctx;
  const auth = await deps.authority(pilot.workspace_id, pilot.owner_id, "source");
  if (!auth.ok) {
    const reason = auth.reason ?? "The owner may no longer source.";
    if (pilot.last_error !== reason) await deps.updateAutopilot(pilot, { last_error: short(reason), last_error_at: now.toISOString() });
    if (running && (await stopRun(ctx, running, `Stopped: ${reason}`))) return "source-stopped";
    return null;
  }
  if (running) {
    const job = running.sourcing_job_id ? await deps.sourcing.job(pilot.workspace_id, running.sourcing_job_id) : null;
    if (job && job.status === "active") {
      if (job.claim_until && Date.parse(job.claim_until) > now.getTime()) return null;
      await deps.sourcing.advance(pilot, job);
      return "source-advance";
    }
    // The search is over. Its LinkedIn profiles are read in full by the
    // owner's extension, as after any scan (owner rule 2026-12-07); picks
    // wait for those reads so they use the better scores, READS_WAIT_MS at most.
    if (job && !running.reads_until) {
      const queued = await deps.sourcing.queueReads(pilot, job);
      if (queued !== null && pilot.mode !== "source") {
        await deps.missions.waitForReads(running, new Date(now.getTime() + READS_WAIT_MS).toISOString());
        return "source-reading";
      }
    }
    if (job && running.reads_until && now.getTime() < Date.parse(running.reads_until) && (await deps.sourcing.readsPending(pilot)) > 0) return null;
    const added = job ? job.steps.reduce((n, s) => n + s.added, 0) : 0;
    const status = !job ? "failed" : job.status === "completed" ? "completed" : job.status === "partial" ? "partial" : "failed";
    const errors = job ? job.steps.filter((s) => s.error).map((s) => s.error).join(" ") : "Run not found.";
    await deps.missions.finish(running, status, short(`Found ${added} new candidate${added === 1 ? "" : "s"}.${errors ? ` ${errors}` : ""}`, 500), added);
    await selectContacts(ctx, pilot, open);
    return "source-finished";
  }
  if (!due(pilot, now)) return null;
  const state = await deps.readState(pilot.workspace_id);
  const campaign = state.campaigns.find((c) => c.id === pilot.campaign_id);
  const skip = async (summary: string) => {
    await deps.missions.create(pilot, { kind: "source", status: "skipped", summary: short(summary, 500) });
    await deps.updateAutopilot(pilot, { last_source_at: now.toISOString(), last_error: short(summary), last_error_at: now.toISOString() });
    return "source-skipped" as const;
  };
  if (!campaignReady(campaign)) return skip(CAMPAIGN_NOT_READY);
  if (await deps.sourcing.activeJob(pilot)) return null;
  const plan = autopilotSourcePlan(campaign, { webSearch: await deps.sourcing.webSearchReady(state, pilot), limit: pilot.source_limit });
  if (!plan.length) return skip("No source available: add an Anthropic key for LinkedIn web search (or your AI quota is used up), or a GitHub query to the strategy.");
  const started = await deps.sourcing.start(pilot, campaign, plan);
  if (!started.ok) return skip(started.reason);
  await deps.missions.create(pilot, { kind: "source", status: "running", sourcing_job_id: started.job.id,
    summary: `Searching: ${plan.map((p) => `${p.source === "WebSearch" ? "LinkedIn" : p.source} (${p.limit})`).join(", ")}.` });
  await deps.updateAutopilot(pilot, { last_source_at: now.toISOString(), failures: 0, last_error: null, last_error_at: null });
  return "source-start";
}

/** A campaign's step failed: back off, and close its search after too many errors in a row. */
async function recordFailure(ctx: Context, pilot: AutopilotRow, running: MissionRow | undefined, cause: unknown): Promise<void> {
  const failures = (pilot.failures ?? 0) + 1;
  const message = errorText(cause);
  console.error("[agents] campaign step failed", message);
  await ctx.deps.updateAutopilot(pilot, { failures, last_error: short(`Last attempt failed: ${message}`), last_error_at: ctx.now.toISOString() });
  if (running && failures >= RUN_MAX_FAILURES) await stopRun(ctx, running, `Stopped after ${failures} errors in a row (${message}).`);
}

/* ---- the tick --------------------------------------------------------------------- */

export async function runTick(deps: TickDeps, options: TickOptions = {}): Promise<TickResult> {
  const now = deps.now();
  const [open, pilots, runningMissions] = await Promise.all([deps.outreach.open(), deps.autopilots(), deps.missions.running()]);
  const workspaceIds = [...new Set([...pilots, ...open, ...runningMissions].map((r) => r.workspace_id))];
  const policies = workspaceIds.length ? await deps.policies(workspaceIds) : new Map<string, WorkspacePolicy>();
  const ctx: Context = {
    deps,
    now,
    pilots,
    policy: (workspaceId) => policies.get(workspaceId) ?? DEFAULT_POLICY,
    pilot: (workspaceId, campaignId) => pilots.find((p) => p.workspace_id === workspaceId && p.campaign_id === campaignId),
    live: (pilot) => Boolean(pilot && pilot.enabled && (policies.get(pilot.workspace_id) ?? DEFAULT_POLICY).autopilotEnabled),
  };

  // 1. Follow-ups, each on its own.
  let followUps = 0;
  for (const row of open) {
    if (row.state !== "queued" && row.state !== "awaiting_lookup") continue;
    try {
      if (await followUp(ctx, row)) followUps++;
    } catch (cause) {
      console.error("[agents] follow-up failed", errorText(cause));
    }
  }
  if (options.reviews !== false) followUps += await followReviews(ctx, open.filter((r) => (r.state === "drafted" || r.state === "approved") && r.message_id));

  // 2. Searches that must not go on.
  let stopped = 0;
  for (const mission of runningMissions) {
    if (mission.kind !== "source") continue;
    const pilot = ctx.pilot(mission.workspace_id, mission.campaign_id);
    if (ctx.live(pilot)) continue;
    const reason = !pilot ? "Stopped: the autopilot was removed." : !pilot.enabled ? "Stopped: the autopilot was turned off." : "Stopped: an admin paused autopilots for the workspace.";
    try {
      if (await stopRun(ctx, mission, reason)) stopped++;
    } catch (cause) {
      console.error("[agents] stop failed", errorText(cause));
    }
  }

  // 3. One contact. Picks of a paused workspace keep waiting; one blocked
  //    for later (retry_at) never holds up the others.
  const refreshed = followUps || stopped ? await deps.outreach.open() : open;
  const next = refreshed
    .filter((r) => r.state === "selected" && (!r.retry_at || Date.parse(r.retry_at) <= now.getTime()))
    .filter((r) => {
      const pilot = ctx.pilot(r.workspace_id, r.campaign_id);
      return !pilot || !pilot.enabled || ctx.policy(r.workspace_id).autopilotEnabled;
    })
    .sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
  if (next) {
    const pilot = ctx.pilot(next.workspace_id, next.campaign_id);
    let detail: string;
    if (!pilot || !pilot.enabled) {
      await deps.outreach.update(next, { state: "skipped", reason: "The campaign's autopilot was turned off." });
      detail = "skipped: autopilot off";
    } else {
      detail = await contactSafely(ctx, next, pilot);
    }
    return { action: "contact", detail, followUps, more: true };
  }

  // 4. One sourcing step; a campaign that fails backs off and lets the others run.
  const ordered = pilots.filter((p) => ctx.live(p)).sort((a, b) => (a.last_source_at ?? "").localeCompare(b.last_source_at ?? ""));
  for (const pilot of ordered) {
    if (pilot.failures > 0 && pilot.last_error_at && now.getTime() - Date.parse(pilot.last_error_at) < retryDelayMs(pilot.failures)) continue;
    const running = runningMissions.find((m) => m.kind === "source" && m.workspace_id === pilot.workspace_id && m.campaign_id === pilot.campaign_id);
    try {
      const action = await sourcingStep(ctx, pilot, running, refreshed);
      if (!action) continue;
      if (pilot.failures > 0 && (action === "source-advance" || action === "source-finished")) {
        await deps.updateAutopilot(pilot, { failures: 0, last_error: null, last_error_at: null });
      }
      return { action, detail: pilot.campaign_id, followUps, more: true };
    } catch (cause) {
      try {
        await recordFailure(ctx, pilot, running, cause);
      } catch (inner) {
        console.error("[agents] failure not recorded", errorText(inner));
      }
    }
  }
  return { action: stopped ? "source-stopped" : "idle", followUps, more: stopped > 0 };
}
