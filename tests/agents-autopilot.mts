/* ============================================================================
   tests/agents-autopilot.mts
   Campaign autopilot (ADR 0002, .scratch/autopilot-product/spec.md): who the
   agent may contact, the invitation note limit, the sourcing plan, the
   schedule, the "LinkedIn sent" transition, and the tick's decisions with
   fake dependencies (no database, no network): modes, the admins' policy,
   errors kept to one row or one campaign, the kill switch.
   ========================================================================== */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildSeedState } from "../src/lib/seed";
import type { Candidate, OutreachMessage, WorkspaceState } from "../src/lib/types";
import {
  INVITATION_NOTE_MAX,
  agentContactBlocker,
  agentReviewMessage,
  autopilotSourcePlan,
  fitInvitationNote,
  parseAgentAllowlist,
  pickTopCandidates,
} from "../src/lib/agents/autopilot";
import {
  CAMPAIGN_NOT_READY,
  CONTACT_MAX_ATTEMPTS,
  LOOKUP_TIMEOUT_MS,
  RUN_MAX_FAILURES,
  autopilotDue,
  autopilotStatus,
  lastScheduledRun,
  nextScheduledRun,
  pendingApprovalCap,
  retryDelayMs,
  runnerOk,
  safeTimeZone,
  weekStats,
  type WorkspacePolicy,
} from "../src/lib/agents/autopilot-model";
import { recordLinkedInSent } from "../src/lib/store/workspace-transitions";
import {
  runTick,
  type AgentOutreachRow,
  type AutopilotRow,
  type ContactLookup,
  type MissionRow,
  type NewOutreachRow,
  type OutboxStatus,
  type Relationship,
  type TickDeps,
} from "../src/lib/agents/tick";
import { jobStatus, type CampaignSourcingJob, type SourceChoice } from "../src/lib/sourcing/unified-contract";

const WS = "00000000-0000-4000-8000-0000000000aa";
const OWNER = "00000000-0000-4000-8000-0000000000bb";

function fixture(): { state: WorkspaceState; campaignId: string } {
  const state = structuredClone(buildSeedState());
  const campaign = state.campaigns[0];
  campaign.status = "Sourcing";
  const template = state.candidates.find((c) => c.campaignId === campaign.id) ?? state.candidates[0];
  const make = (i: number, score: number, extra: Partial<Candidate> = {}): Candidate => ({
    ...structuredClone(template),
    id: `cand_t${i}`,
    name: `Test Person ${i}`,
    campaignId: campaign.id,
    stage: "Sourced",
    matchScore: score,
    linkedinUrl: `https://www.linkedin.com/in/test-person-${i}`,
    outreachHistory: [],
    lastContactedAt: null,
    complianceFlags: { ...template.complianceFlags, doNotContact: false, unsubscribed: false, suppressed: false, anonymized: false },
    createdAt: new Date(2026, 10, i).toISOString(),
    ...extra,
  });
  state.candidates = [
    make(1, 91), make(2, 88), make(3, 85), make(4, 80), make(5, 60),
    make(6, 95, { complianceFlags: { ...template.complianceFlags, doNotContact: true } }),
    make(7, 94, { stage: "Contacted" }),
    make(8, 93, { linkedinUrl: "" }),
  ];
  state.outreach = [];
  return { state, campaignId: campaign.id };
}

test("only Sourced, contactable candidates with a LinkedIn profile are eligible", () => {
  const { state, campaignId } = fixture();
  const campaign = state.campaigns.find((c) => c.id === campaignId);
  const byId = (id: string) => state.candidates.find((c) => c.id === id)!;
  assert.equal(agentContactBlocker(byId("cand_t1"), campaign, state), null);
  assert.ok(agentContactBlocker(byId("cand_t6"), campaign, state));
  assert.ok(agentContactBlocker(byId("cand_t7"), campaign, state));
  assert.ok(agentContactBlocker(byId("cand_t8"), campaign, state));
});

test("the best N at or above the threshold, skipping already picked ones", () => {
  const { state, campaignId } = fixture();
  const top = pickTopCandidates(state, campaignId, { count: 3, minScore: 70 });
  assert.deepEqual(top.map((c) => c.id), ["cand_t1", "cand_t2", "cand_t3"]);
  const next = pickTopCandidates(state, campaignId, { count: 3, minScore: 70, exclude: new Set(["cand_t1", "cand_t2"]) });
  assert.deepEqual(next.map((c) => c.id), ["cand_t3", "cand_t4"]);
  state.outreach = [{ ...structuredClone(buildSeedState().outreach[0] ?? {}), id: "msg_x", candidateId: "cand_t1", campaignId, status: "Needs Approval" } as WorkspaceState["outreach"][number]];
  assert.ok(!pickTopCandidates(state, campaignId, { count: 5, minScore: 0 }).some((c) => c.id === "cand_t1"), "a drafted candidate is not picked");
});

test("AGENTS_LINKEDIN_ALLOWLIST: unset means no limit, set means only those profiles, a typo means nobody", () => {
  assert.equal(parseAgentAllowlist(undefined), null);
  assert.equal(parseAgentAllowlist("  "), null);
  const allow = parseAgentAllowlist("https://www.linkedin.com/in/Test-Person-2/, test-person-3\nnot/a/profile")!;
  assert.deepEqual([...allow].sort(), ["test-person-2", "test-person-3"]);
  assert.equal(parseAgentAllowlist("!!!")!.size, 0);
  const { state, campaignId } = fixture();
  const top = pickTopCandidates(state, campaignId, { count: 5, minScore: 70, allow });
  assert.deepEqual(top.map((c) => c.id), ["cand_t2", "cand_t3"]);
  assert.equal(pickTopCandidates(state, campaignId, { count: 5, minScore: 0, allow: new Set() }).length, 0);
  const campaign = state.campaigns.find((c) => c.id === campaignId);
  assert.match(agentContactBlocker(state.candidates[0], campaign, state, allow) ?? "", /allowlist/);
});

test("an invitation note never exceeds LinkedIn's 300 characters", () => {
  const long = "Hello Ada, I read your work on distributed systems and it is impressive. ".repeat(10);
  const note = fitInvitationNote(long);
  assert.ok(note.length <= INVITATION_NOTE_MAX, `${note.length}`);
  assert.ok(note.length > 80);
  assert.equal(fitInvitationNote("Short note."), "Short note.");
  assert.doesNotMatch(note, /  /, "sentences joined by one space");
  const words = fitInvitationNote("word ".repeat(200));
  assert.ok(words.length <= INVITATION_NOTE_MAX);
});

test("the search plan uses the reviewed strategy's queries", () => {
  const { state, campaignId } = fixture();
  const campaign = state.campaigns.find((c) => c.id === campaignId)!;
  const plan = autopilotSourcePlan(campaign, { webSearch: true, limit: 8 });
  assert.ok(plan.every((p) => p.limit === 8 && p.query.length > 0 && p.query.length <= 256));
  assert.equal(autopilotSourcePlan(campaign, { webSearch: false, limit: 8 }).some((p) => p.source === "WebSearch"), false);
});

test("recordLinkedInSent schedules the message and moves the candidate to Contacted", () => {
  const { state, campaignId } = fixture();
  const message = { ...structuredClone(buildSeedState().outreach[0]), id: "msg_s", candidateId: "cand_t1", campaignId, channel: "LinkedIn" as const, status: "Pending Manual Send" as const };
  state.outreach = [message];
  const next = recordLinkedInSent(state, "msg_s", "2026-11-09T10:00:00.000Z", { reason: "r", notes: "n" });
  assert.equal(next.outreach[0].status, "Scheduled");
  // A LinkedIn message really left: it counts as a real send even in email dry-run.
  assert.equal(next.outreach[0].dryRun, false);
  assert.equal(next.outreach[0].sentAt, "2026-11-09T10:00:00.000Z");
  const candidate = next.candidates.find((c) => c.id === "cand_t1")!;
  assert.equal(candidate.stage, "Contacted");
  assert.equal(candidate.lastContactedAt, "2026-11-09T10:00:00.000Z");
  assert.equal(next.ledger[0].status, "sent");
  assert.equal(recordLinkedInSent(state, "missing", "x", { reason: "r", notes: "n" }), state);
});

test("a draft for approval lands in the approval queue, not approved by anyone", () => {
  const { state, campaignId } = fixture();
  const campaign = state.campaigns.find((c) => c.id === campaignId)!;
  const message = agentReviewMessage({ candidate: state.candidates[0], campaign, settings: state.settings, draftedBy: "ai", id: "msg_r",
    gen: { subject: "LinkedIn", body: "Hi", personalizationEvidence: [], channel: "LinkedIn" } });
  assert.equal(message.status, "Needs Approval");
  assert.equal(message.approvedBy, null);
  assert.equal(message.channel, "LinkedIn");
  assert.equal(message.id, "msg_r");
});

/* ---- schedule -------------------------------------------------------------- */

test("schedule: weekdays at 08:00 Paris time, across a weekend and a time change", () => {
  const paris = { schedule: "weekdays" as const, runHour: 8, timezone: "Europe/Paris" };
  // Saturday 14 Nov 2026, 11:00 Paris (UTC+1).
  const saturday = new Date("2026-11-14T10:00:00.000Z");
  assert.equal(lastScheduledRun(paris, saturday).toISOString(), "2026-11-13T07:00:00.000Z", "Friday 08:00 Paris");
  assert.equal(nextScheduledRun(paris, saturday).toISOString(), "2026-11-16T07:00:00.000Z", "Monday 08:00 Paris");
  assert.equal(autopilotDue({ ...paris, lastSourceAt: "2026-11-13T07:00:30.000Z" }, saturday), false, "ran on Friday: not due on Saturday");
  assert.equal(autopilotDue({ ...paris, lastSourceAt: "2026-11-13T07:00:30.000Z" }, new Date("2026-11-16T07:01:00.000Z")), true, "due on Monday morning");
  assert.equal(autopilotDue({ ...paris, lastSourceAt: null }, saturday), true, "turned on: runs once at once");
  // Summer time (UTC+2).
  const summer = { schedule: "daily" as const, runHour: 8, timezone: "Europe/Paris" };
  assert.equal(nextScheduledRun(summer, new Date("2026-07-01T05:00:00.000Z")).toISOString(), "2026-07-01T06:00:00.000Z");
  assert.equal(nextScheduledRun({ schedule: "weekly", runHour: 9, timezone: "UTC" }, new Date("2026-11-16T09:00:00.000Z")).toISOString(), "2026-11-23T09:00:00.000Z");
  assert.equal(nextScheduledRun({ schedule: "twice_weekly", runHour: 9, timezone: "UTC" }, new Date("2026-11-16T09:00:00.000Z")).toISOString(), "2026-11-19T09:00:00.000Z", "Monday, then Thursday");
  assert.equal(safeTimeZone("Not/AZone"), "UTC");
  assert.equal(safeTimeZone("America/New_York"), "America/New_York");
});

test("status, back-off and stats the pages show", () => {
  const base = { enabled: true, workspaceOn: true, runnerOk: true, working: false, attention: null };
  assert.equal(autopilotStatus({ ...base, enabled: false }).key, "off");
  assert.equal(autopilotStatus({ ...base, workspaceOn: false }).key, "paused");
  assert.equal(autopilotStatus({ ...base, runnerOk: false }).key, "attention");
  assert.equal(autopilotStatus({ ...base, attention: "LinkedIn not connected" }).key, "attention");
  assert.equal(autopilotStatus({ ...base, working: true }).key, "working");
  assert.equal(autopilotStatus(base).key, "scheduled");
  assert.equal(retryDelayMs(0), 0);
  assert.equal(retryDelayMs(1), 5 * 60_000);
  assert.equal(retryDelayMs(2), 10 * 60_000);
  assert.equal(retryDelayMs(30), 6 * 3600_000);
  assert.equal(pendingApprovalCap(3), 6);
  const now = new Date("2026-11-09T12:00:00.000Z");
  assert.equal(runnerOk({ agentsEnabled: true, runnerSeenAt: "2026-11-09T11:58:00.000Z", bridgeEnabled: true, allowlistSize: null }, now), true);
  assert.equal(runnerOk({ agentsEnabled: true, runnerSeenAt: "2026-11-09T11:00:00.000Z", bridgeEnabled: true, allowlistSize: null }, now), false, "stale heartbeat");
  assert.equal(runnerOk({ agentsEnabled: false, runnerSeenAt: "2026-11-09T11:59:00.000Z", bridgeEnabled: true, allowlistSize: null }, now), false);
  const stats = weekStats(
    [{ id: "m", campaignId: "c", kind: "source", status: "completed", summary: null, startedAt: "2026-11-08T08:00:00.000Z", finishedAt: "2026-11-08T08:05:00.000Z", added: 4 },
      { id: "o", campaignId: "c", kind: "source", status: "completed", summary: null, startedAt: "2026-10-01T08:00:00.000Z", finishedAt: "2026-10-01T08:05:00.000Z", added: 9 }],
    [{ campaignId: "c", candidateId: "a", state: "drafted", mode: "review", kind: null, score: 80, reason: null, createdAt: "2026-11-08T08:06:00.000Z", updatedAt: "2026-11-08T08:06:00.000Z" },
      { campaignId: "c", candidateId: "b", state: "sent", mode: "auto", kind: "invitation", score: 90, reason: null, createdAt: "2026-11-08T08:06:00.000Z", updatedAt: "2026-11-08T09:00:00.000Z" }],
    now,
  );
  assert.deepEqual(stats, { found: 4, picked: 2, waiting: 1, sent: 1 });
});

/* ---- tick with fakes --------------------------------------------------------- */

interface World {
  state: WorkspaceState;
  pilots: AutopilotRow[];
  policy: WorkspacePolicy | null;
  missions: MissionRow[];
  outreach: AgentOutreachRow[];
  jobs: CampaignSourcingJob[];
  relationship: ContactLookup;
  known: Relationship | null;
  outbox: Map<string, OutboxStatus>;
  queued: { candidateId: string; kind: string; body: string }[];
  started: SourceChoice[][];
  advanced: number;
  authorityOk: boolean;
  bridge: boolean;
  account: boolean;
  drafts: number;
  draftKinds: string[];
  now: Date;
  allowlist?: ReadonlySet<string> | null;
  readsQueued: number | null;
  readsPending: number;
  closed: string[];
  failAdvance: Set<string>;
  failDraftFor: Set<string>;
  /** Ids and creation order, shared by every deps(w) of a world. */
  seq: number;
}

function pilot(campaignId: string, extra: Partial<AutopilotRow> = {}): AutopilotRow {
  return { id: `p_${campaignId}`, workspace_id: WS, campaign_id: campaignId, owner_id: OWNER, enabled: true, mode: "auto", schedule: "daily", run_hour: 8,
    timezone: "UTC", source_limit: 8, contacts_per_run: 3, min_score: 70, last_source_at: null, last_contact_at: null, failures: 0, last_error: null, last_error_at: null, ...extra };
}

function world(): World {
  const { state, campaignId } = fixture();
  return {
    state,
    pilots: [pilot(campaignId)],
    policy: { autopilotEnabled: true, autoSendAllowed: true, dailyContactCap: 10 },
    missions: [], outreach: [], jobs: [], relationship: { ok: true, relationship: "none", lookupError: null }, known: null,
    outbox: new Map(), queued: [], started: [], advanced: 0, authorityOk: true, bridge: true, account: true, drafts: 0, draftKinds: [],
    // Monday 9 Nov 2026, 12:00 UTC: today's 08:00 run is past.
    now: new Date("2026-11-09T12:00:00.000Z"),
    readsQueued: null, readsPending: 0, closed: [], failAdvance: new Set(), failDraftFor: new Set(), seq: 0,
  };
}

function deps(w: World): TickDeps {
  const id = (p: string) => `${p}_${++w.seq}`;
  return {
    now: () => w.now,
    autopilots: async () => w.pilots,
    policies: async () => new Map(w.policy ? [[WS, w.policy]] : []),
    updateAutopilot: async (row, patch) => { Object.assign(w.pilots.find((p) => p.id === row.id)!, patch); },
    authority: async () => w.authorityOk ? { ok: true, name: "Michael" } : { ok: false, reason: "The owner revoked the agents.", name: "Michael" },
    readState: async () => structuredClone(w.state),
    mutateState: async (_ws, change) => {
      const next = change(structuredClone(w.state));
      if (next) w.state = next;
      return next;
    },
    sourcing: {
      webSearchReady: () => true,
      activeJob: async (row) => w.jobs.find((j) => j.status === "active" && j.campaign_id === row.campaign_id) ?? null,
      job: async (_ws, jobId) => w.jobs.find((j) => j.id === jobId) ?? null,
      start: async (row, _campaign, plan) => {
        w.started.push(plan);
        const job = { id: id("job"), workspace_id: WS, actor_id: row.owner_id, campaign_id: row.campaign_id, campaign_snapshot: {},
          status: "active", steps: [{ source: "GitHub", query: "q", limit: 8, status: "queued", found: 0, added: 0, duplicates: 0, excluded: 0 }],
          revision: 0, claim_token: null, claim_until: null, created_at: w.now.toISOString() } as unknown as CampaignSourcingJob;
        w.jobs.push(job);
        return { ok: true, job };
      },
      advance: async (row, job) => {
        if (w.failAdvance.has(row.campaign_id)) throw new Error("Provider exploded.");
        w.advanced++;
        job.status = "completed";
        job.steps = job.steps.map((s) => ({ ...s, status: "completed", added: 2 }));
      },
      close: async (job) => {
        if (job.claim_until && Date.parse(job.claim_until) > w.now.getTime()) return false;
        job.steps = job.steps.map((s) => (["queued", "starting", "running"].includes(s.status) ? { ...s, status: "failed" as const } : s));
        job.status = jobStatus(job.steps);
        w.closed.push(job.id);
        return true;
      },
      queueReads: async () => w.readsQueued,
      readsPending: async () => w.readsPending,
    },
    missions: {
      running: async () => w.missions.filter((m) => m.status === "running" && m.kind === "source").map((m) => ({ ...m })),
      create: async (row, m) => {
        const mission: MissionRow = { id: id("mis"), workspace_id: WS, campaign_id: row.campaign_id, on_behalf_of: row.owner_id,
          kind: m.kind, status: m.status, sourcing_job_id: m.sourcing_job_id ?? null, summary: m.summary ?? null, started_at: w.now.toISOString(), added: 0, reads_until: null };
        w.missions.push(mission);
        return mission;
      },
      finish: async (mission, status, summary, added) => { Object.assign(w.missions.find((m) => m.id === mission.id)!, { status, summary, ...(added === undefined ? {} : { added }) }); },
      waitForReads: async (mission, until) => { Object.assign(w.missions.find((m) => m.id === mission.id)!, { reads_until: until }); },
    },
    outreach: {
      open: async () => w.outreach.filter((r) => ["selected", "awaiting_lookup", "drafted", "approved", "queued"].includes(r.state)).map((r) => ({ ...r })),
      pickedCandidates: async () => new Set(w.outreach.map((r) => r.candidate_id)),
      insert: async (rows) => {
        for (const r of rows) {
          if (w.outreach.some((x) => x.candidate_id === r.candidate_id && x.campaign_id === r.campaign_id)) continue;
          w.outreach.push({ ...r, id: id("ao"), message_id: null, kind: null, outbox_id: null, reason: null, attempts: 0, retry_at: null, queued_at: null,
            created_at: new Date(w.now.getTime() + w.seq).toISOString(), updated_at: w.now.toISOString() });
        }
      },
      update: async (row, patch) => { Object.assign(w.outreach.find((r) => r.id === row.id)!, patch, { updated_at: w.now.toISOString() }); },
      queuedSince: async (_ws, _owner, since) => w.outreach.filter((r) => r.queued_at && r.queued_at >= since).length,
    },
    linkedin: {
      enabled: () => w.bridge,
      allowlist: w.allowlist ?? null,
      hasAccount: async () => w.account,
      contact: async () => w.relationship,
      known: async () => w.known,
      queue: async (row, kind, body) => {
        w.queued.push({ candidateId: row.candidate_id, kind, body });
        const outboxId = id("out");
        w.outbox.set(outboxId, { status: "queued", error: null, sentAt: null });
        return { ok: true, outboxId };
      },
      outbox: async (row) => (row.outbox_id ? w.outbox.get(row.outbox_id) ?? null : null),
      cancel: async (row) => {
        const item = row.outbox_id ? w.outbox.get(row.outbox_id) : undefined;
        if (!item || item.status === "cancelled") return true;
        if (item.status !== "queued" && item.status !== "resolving") return false;
        item.status = "cancelled";
        return true;
      },
    },
    draft: async ({ kind, candidateId }) => {
      if (w.failDraftFor.has(candidateId)) throw new Error("Workspace changed repeatedly; the agent will retry on its next tick.");
      w.drafts++;
      w.draftKinds.push(kind);
      return { draftedBy: "ai", gen: { subject: "LinkedIn", body: kind === "invitation" ? "Hi, your work on Rust stood out. Open to connect?" : "Hello, a role you may like.", personalizationEvidence: [], channel: "LinkedIn" } };
    },
  };
}

function pick(w: World, candidateId: string, extra: Partial<NewOutreachRow> = {}) {
  return deps(w).outreach.insert([{ workspace_id: WS, campaign_id: w.pilots[0].campaign_id, candidate_id: candidateId, owner_id: OWNER, mission_id: null, state: "selected", mode: "auto", score: 91, ...extra }]);
}

const rested = (w: World) => { w.pilots[0].last_source_at = w.now.toISOString(); };

test("a due campaign starts a durable search, then picks the best three when it ends", async () => {
  const w = world();
  const d = deps(w);
  const first = await runTick(d);
  assert.equal(first.action, "source-start");
  assert.equal(w.started.length, 1);
  assert.equal(w.pilots[0].last_source_at, w.now.toISOString());
  assert.equal((await runTick(d)).action, "source-advance");
  assert.equal(w.advanced, 1);
  const finished = await runTick(d);
  assert.equal(finished.action, "source-finished");
  assert.deepEqual(w.outreach.map((r) => r.candidate_id), ["cand_t1", "cand_t2", "cand_t3"]);
  assert.ok(w.outreach.every((r) => r.state === "selected" && r.owner_id === OWNER && r.mode === "auto"));
  const search = w.missions.find((m) => m.kind === "source")!;
  assert.equal(search.status, "completed");
  assert.equal(search.added, 2);
  assert.equal(w.missions.find((m) => m.kind === "contact")?.status, "completed");
});

test("picks wait for the owner's extension to read the new profiles in full, two hours at most", async () => {
  const w = world();
  w.readsQueued = 3;
  w.readsPending = 3;
  const d = deps(w);
  await runTick(d); // start
  await runTick(d); // advance
  assert.equal((await runTick(d)).action, "source-reading");
  assert.ok(w.missions[0].reads_until);
  assert.equal(w.outreach.length, 0);
  assert.equal((await runTick(d)).action, "idle", "reads pending: nothing to do yet");
  w.readsPending = 0;
  assert.equal((await runTick(d)).action, "source-finished");
  assert.equal(w.outreach.length, 3);
  // Reads that never end: picks go ahead after the wait.
  const late = world();
  late.readsQueued = 5;
  late.readsPending = 5;
  const dl = deps(late);
  await runTick(dl); await runTick(dl); await runTick(dl);
  late.now = new Date(late.now.getTime() + 2 * 3600_000 + 1000);
  assert.equal((await runTick(dl)).action, "source-finished");
});

test("prepare mode: the best candidates get a draft in the approval queue, nothing reaches LinkedIn", async () => {
  const w = world();
  w.pilots[0].mode = "review";
  const d = deps(w);
  await runTick(d); await runTick(d); await runTick(d);
  assert.ok(w.outreach.every((r) => r.mode === "review"));
  for (let i = 0; i < 3; i++) assert.equal((await runTick(d)).action, "contact");
  assert.equal(w.queued.length, 0, "never queued on LinkedIn");
  assert.ok(w.outreach.every((r) => r.state === "drafted"));
  assert.deepEqual(w.draftKinds, ["invitation", "invitation", "invitation"], "not known as connected: short enough for an invitation note");
  const drafts = w.state.outreach.filter((m) => w.outreach.some((r) => r.message_id === m.id));
  assert.equal(drafts.length, 3);
  assert.ok(drafts.every((m) => m.status === "Needs Approval" && m.approvedBy === null && m.channel === "LinkedIn"));
  assert.equal(w.state.candidates.find((c) => c.id === "cand_t1")?.stage, "Sourced");
  // The recruiter approves one (it is sent), rejects another, deletes the third.
  const [a, b, c] = w.outreach;
  w.state.outreach = w.state.outreach
    .map((m): OutreachMessage => (m.id === a.message_id ? { ...m, status: "Scheduled", sentAt: w.now.toISOString() } : m.id === b.message_id ? { ...m, status: "Rejected" } : m))
    .filter((m) => m.id !== c.message_id);
  const follow = await runTick(d);
  assert.equal(follow.followUps, 3);
  assert.equal(a.state, "sent");
  assert.equal(b.state, "rejected");
  assert.equal(c.state, "skipped");
});

test("prepare mode writes a message, not a note, to a known connection", async () => {
  const w = world();
  w.pilots[0].mode = "review";
  w.known = "connected";
  rested(w);
  await pick(w, "cand_t1", { mode: "review" });
  await runTick(deps(w));
  assert.deepEqual(w.draftKinds, ["message"]);
});

test("prepare mode stops picking while too many drafts wait for approval", async () => {
  const w = world();
  w.pilots[0].mode = "review";
  for (const id of ["cand_t1", "cand_t2", "cand_t3", "cand_t4", "cand_t5", "cand_t8"]) {
    await pick(w, id, { mode: "review", state: "drafted" });
  }
  assert.equal(pendingApprovalCap(w.pilots[0].contacts_per_run), 6);
  const d = deps(w);
  await runTick(d, { reviews: false }); await runTick(d, { reviews: false }); await runTick(d, { reviews: false });
  const picks = w.missions.find((m) => m.kind === "contact")!;
  assert.equal(picks.status, "skipped");
  assert.match(picks.summary ?? "", /wait for your approval/);
  assert.equal(w.outreach.length, 6, "no new pick");
});

test("automatic mode: a non-connection gets an invitation note, recorded as approved by the agent and waiting to be sent", async () => {
  const w = world();
  rested(w);
  await pick(w, "cand_t1");
  const result = await runTick(deps(w));
  assert.equal(result.action, "contact");
  assert.equal(w.queued.length, 1);
  assert.equal(w.queued[0].kind, "invitation");
  assert.ok(w.queued[0].body.length <= INVITATION_NOTE_MAX);
  const row = w.outreach[0];
  assert.equal(row.state, "queued");
  assert.ok(row.queued_at);
  const message = w.state.outreach.find((m) => m.id === row.message_id)!;
  assert.equal(message.status, "Pending Manual Send");
  assert.equal(message.channel, "LinkedIn");
  assert.match(message.approvedBy ?? "", /ARIA agent for Michael/);
  assert.equal(w.state.candidates.find((c) => c.id === "cand_t1")?.stage, "Sourced", "not contacted until the extension confirms");
});

test("an unknown relationship waits for the owner's extension to look the profile up", async () => {
  const w = world();
  rested(w);
  w.relationship = { ok: true, relationship: "unknown", lookupError: null };
  await pick(w, "cand_t1");
  await runTick(deps(w));
  assert.equal(w.outreach[0].state, "awaiting_lookup");
  assert.equal(w.drafts, 0);
  w.relationship = { ok: true, relationship: "connected", lookupError: null };
  await runTick(deps(w));
  assert.equal(w.outreach[0].state, "queued");
  assert.equal(w.queued[0].kind, "message");
});

test("a look-up that never comes back prepares the message for approval instead of burning the pick", async () => {
  const w = world();
  rested(w);
  w.relationship = { ok: true, relationship: "unknown", lookupError: null };
  await pick(w, "cand_t1");
  const d = deps(w);
  await runTick(d);
  assert.equal(w.outreach[0].state, "awaiting_lookup");
  w.now = new Date(w.now.getTime() + LOOKUP_TIMEOUT_MS + 60_000);
  rested(w);
  await runTick(d);
  assert.equal(w.outreach[0].mode, "review");
  await runTick(d);
  assert.equal(w.outreach[0].state, "drafted");
  assert.match(w.outreach[0].reason ?? "", /3 days/);
  assert.equal(w.queued.length, 0);
});

test("the extension's send moves the candidate to Contacted; a refusal is reported, never retried", async () => {
  const w = world();
  rested(w);
  const d = deps(w);
  await pick(w, "cand_t1");
  await pick(w, "cand_t2", { score: 88 });
  await runTick(d);
  await runTick(d);
  const [a, b] = w.outreach;
  w.outbox.set(a.outbox_id!, { status: "sent", error: null, sentAt: "2026-11-09T12:05:00.000Z" });
  w.outbox.set(b.outbox_id!, { status: "failed", error: "Weekly invitation limit", sentAt: null });
  const result = await runTick(d);
  assert.equal(result.followUps, 2);
  assert.equal(a.state, "sent");
  assert.equal(b.state, "failed");
  assert.match(b.reason ?? "", /Weekly invitation limit/);
  assert.equal(w.state.candidates.find((c) => c.id === "cand_t1")?.stage, "Contacted");
  assert.equal(w.state.outreach.find((m) => m.id === a.message_id)?.status, "Scheduled");
  assert.equal(w.queued.length, 2, "nothing queued again");
});

test("the kill switch holds on every tick: a queued write whose permission is gone is cancelled and goes back to approval", async () => {
  for (const [label, revoke] of [
    ["sending disallowed", (w: World) => { w.policy = { ...w.policy!, autoSendAllowed: false }; }],
    ["workspace paused", (w: World) => { w.policy = { ...w.policy!, autopilotEnabled: false }; }],
    ["autopilot off", (w: World) => { w.pilots[0].enabled = false; }],
    ["mode changed", (w: World) => { w.pilots[0].mode = "review"; }],
  ] as const) {
    const w = world();
    rested(w);
    const d = deps(w);
    await pick(w, "cand_t1");
    await runTick(d);
    const row = w.outreach[0];
    assert.equal(row.state, "queued", label);
    const outboxId = row.outbox_id!;
    revoke(w);
    await runTick(d);
    assert.equal(w.outbox.get(outboxId)?.status, "cancelled", label);
    assert.equal(row.state, "drafted", label);
    assert.equal(w.state.outreach.find((m) => m.id === row.message_id)?.status, "Needs Approval", label);
  }
  // A write already being sent is left to finish.
  const w = world();
  rested(w);
  const d = deps(w);
  await pick(w, "cand_t1");
  await runTick(d);
  w.outbox.set(w.outreach[0].outbox_id!, { status: "sending", error: null, sentAt: null });
  w.policy = { ...w.policy!, autoSendAllowed: false };
  await runTick(d);
  assert.equal(w.outreach[0].state, "queued");
});

test("bridge off, LinkedIn not paired or automatic sending disallowed: the message waits for approval, the pick is not burned", async () => {
  const setups: [string, (w: World) => void, RegExp][] = [
    ["bridge off", (w) => { w.bridge = false; }, /bridge is off/],
    ["no LinkedIn", (w) => { w.account = false; }, /not connected/],
    ["not allowed", (w) => { w.policy = { ...w.policy!, autoSendAllowed: false }; }, /Automatic sending is off/],
    ["allowlist", (w) => { w.allowlist = new Set(["someone-else"]); }, /allowlist/],
  ];
  for (const [label, setup, reason] of setups) {
    const w = world();
    rested(w);
    setup(w);
    await pick(w, "cand_t1");
    await runTick(deps(w));
    assert.equal(w.queued.length, 0, label);
    assert.equal(w.outreach[0].state, "drafted", label);
    assert.match(w.outreach[0].reason ?? "", reason, label);
    const message = w.state.outreach.find((m) => m.id === w.outreach[0].message_id)!;
    assert.equal(message.status, "Needs Approval", label);
  }
});

test("a revoked delegation stops the contact before any draft", async () => {
  const w = world();
  rested(w);
  w.authorityOk = false;
  await pick(w, "cand_t1");
  await runTick(deps(w));
  assert.equal(w.outreach[0].state, "skipped");
  assert.equal(w.drafts, 0);
  assert.equal(w.queued.length, 0);
});

test("a draft saved before a crash is queued as is, never drafted twice", async () => {
  const w = world();
  rested(w);
  const d = deps(w);
  await pick(w, "cand_t1");
  const message = { ...structuredClone(buildSeedState().outreach[0]), id: "msg_saved", candidateId: "cand_t1", campaignId: w.pilots[0].campaign_id, channel: "LinkedIn" as const, status: "Pending Manual Send" as const, body: "Saved note." };
  w.state.outreach = [message];
  w.outreach[0].message_id = "msg_saved";
  await runTick(d);
  assert.equal(w.drafts, 0);
  assert.equal(w.queued[0].body, "Saved note.");
  assert.equal(w.outreach[0].state, "queued");
});

test("the allowlist is checked again right before queueing: a draft saved earlier goes back to approval", async () => {
  const w = world();
  rested(w);
  w.allowlist = new Set(["test-person-2"]);
  const d = deps(w);
  await pick(w, "cand_t1");
  const message = { ...structuredClone(buildSeedState().outreach[0]), id: "msg_saved", candidateId: "cand_t1", campaignId: w.pilots[0].campaign_id, channel: "LinkedIn" as const,
    status: "Pending Manual Send" as const, approvedBy: "ARIA agent for Michael", body: "Saved note." };
  w.state.outreach = [message];
  w.outreach[0].message_id = "msg_saved";
  await runTick(d);
  assert.equal(w.queued.length, 0, "nothing reaches the owner's outbox");
  assert.equal(w.outreach[0].state, "drafted");
  assert.match(w.outreach[0].reason ?? "", /allowlist/);
  const saved = w.state.outreach.find((m) => m.id === "msg_saved")!;
  assert.equal(saved.status, "Needs Approval");
  assert.equal(saved.approvedBy, null);
});

test("with an allowlist, automatic mode picks only allowed profiles; prepare mode is not limited", async () => {
  const w = world();
  w.allowlist = new Set(["test-person-4"]);
  const d = deps(w);
  await runTick(d); await runTick(d); await runTick(d);
  assert.deepEqual(w.outreach.map((r) => r.candidate_id), ["cand_t4"]);
  const r = world();
  r.pilots[0].mode = "review";
  r.allowlist = new Set(["test-person-4"]);
  const dr = deps(r);
  await runTick(dr); await runTick(dr); await runTick(dr);
  assert.deepEqual(r.outreach.map((x) => x.candidate_id), ["cand_t1", "cand_t2", "cand_t3"]);
});

test("the daily cap holds automatic contacts for later, every campaign together", async () => {
  const w = world();
  rested(w);
  w.policy = { ...w.policy!, dailyContactCap: 1 };
  const d = deps(w);
  await pick(w, "cand_t1");
  await pick(w, "cand_t2", { score: 88 });
  await runTick(d);
  assert.equal(w.queued.length, 1);
  const detail = (await runTick(d)).detail;
  assert.equal(detail, "waiting: daily limit");
  const held = w.outreach[1];
  assert.equal(held.state, "selected");
  assert.ok(held.retry_at && Date.parse(held.retry_at) > w.now.getTime());
  assert.equal((await runTick(d)).action, "idle", "held until retry_at");
});

test("one contact that keeps failing never blocks the others; it fails after three tries", async () => {
  const w = world();
  rested(w);
  w.pilots[0].mode = "review";
  w.failDraftFor.add("cand_t1");
  const d = deps(w);
  await pick(w, "cand_t1", { mode: "review" });
  await pick(w, "cand_t2", { mode: "review", score: 88 });
  const first = await runTick(d);
  assert.match(first.detail ?? "", /retry later/);
  assert.equal(w.outreach[0].attempts, 1);
  assert.equal((await runTick(d)).action, "contact");
  assert.equal(w.outreach[1].state, "drafted", "the next pick went ahead");
  for (let i = 1; i < CONTACT_MAX_ATTEMPTS; i++) {
    w.now = new Date(Date.parse(w.outreach[0].retry_at!) + 1000);
    rested(w);
    await runTick(d);
  }
  assert.equal(w.outreach[0].state, "failed");
  assert.match(w.outreach[0].reason ?? "", /Failed 3 times/);
});

test("a campaign whose search keeps failing backs off and lets the others run; its run is closed after too many errors", async () => {
  const w = world();
  const { state } = w;
  const second = state.campaigns[1] ?? { ...structuredClone(state.campaigns[0]), id: "camp_second" };
  if (!state.campaigns.some((c) => c.id === second.id)) state.campaigns.push(second);
  second.status = "Sourcing";
  second.jobAnalysis = structuredClone(state.campaigns[0].jobAnalysis);
  second.sourcingStrategy = structuredClone(state.campaigns[0].sourcingStrategy);
  // A (older last run, so first in line) has a running search; B is due.
  const a = w.pilots[0];
  a.last_source_at = "2026-11-08T08:00:00.000Z";
  w.pilots.push(pilot(second.id, { last_source_at: "2026-11-08T09:00:00.000Z" }));
  // A's search is running and its provider fails.
  const job = { id: "job_a", workspace_id: WS, actor_id: OWNER, campaign_id: a.campaign_id, campaign_snapshot: {}, status: "active",
    steps: [{ source: "GitHub", query: "q", limit: 8, status: "running", found: 0, added: 0, duplicates: 0, excluded: 0 }], revision: 0, claim_token: null, claim_until: null,
    created_at: w.now.toISOString() } as unknown as CampaignSourcingJob;
  w.jobs.push(job);
  w.missions.push({ id: "mis_a", workspace_id: WS, campaign_id: a.campaign_id, on_behalf_of: OWNER, kind: "source", status: "running", sourcing_job_id: "job_a", summary: null, started_at: w.now.toISOString(), added: 0, reads_until: null });
  w.failAdvance.add(a.campaign_id);
  const d = deps(w);
  const result = await runTick(d);
  assert.equal(result.action, "source-start", "the other campaign still ran");
  assert.equal(a.failures, 1);
  assert.match(a.last_error ?? "", /Provider exploded/);
  assert.equal((await runTick(d)).action, "source-advance", "A backs off; B goes on");
  assert.equal(a.failures, 1, "not retried during its back-off");
  a.failures = RUN_MAX_FAILURES - 1;
  a.last_error_at = "2026-11-01T00:00:00.000Z";
  await runTick(d);
  assert.equal(a.failures, RUN_MAX_FAILURES);
  assert.ok(w.closed.includes("job_a"), "the stuck run is closed, the campaign can be searched again");
  assert.equal(w.missions.find((m) => m.id === "mis_a")?.status, "stopped");
});

test("the workspace switch: off (or never set) nothing runs, picks wait, a running search stops", async () => {
  for (const policy of [{ autopilotEnabled: false, autoSendAllowed: true, dailyContactCap: 10 }, null]) {
    const w = world();
    const d = deps(w);
    await runTick(d); // start while on
    w.policy = policy;
    await pick(w, "cand_t1");
    const result = await runTick(d);
    assert.equal(result.action, "source-stopped");
    assert.equal(w.closed.length, 1, "the search run is closed");
    assert.equal(w.missions[0].status, "stopped");
    assert.equal(w.outreach[0].state, "selected", "the pick waits for the switch");
    assert.equal(w.drafts, 0);
    assert.equal((await runTick(d)).action, "idle");
    assert.equal(w.started.length, 1, "no new search");
  }
});

test("an autopilot turned off mid-run, or whose owner lost the right to source, closes its search", async () => {
  const off = world();
  const d = deps(off);
  await runTick(d);
  off.pilots[0].enabled = false;
  assert.equal((await runTick(d)).action, "source-stopped");
  assert.match(off.missions[0].summary ?? "", /turned off/);
  const lost = world();
  const dl = deps(lost);
  await runTick(dl);
  lost.authorityOk = false;
  assert.equal((await runTick(dl)).action, "source-stopped");
  assert.equal(lost.missions[0].status, "stopped");
  assert.match(lost.pilots[0].last_error ?? "", /revoked/);
});

test("nothing due: the tick is idle", async () => {
  const w = world();
  rested(w);
  const result = await runTick(deps(w));
  assert.equal(result.action, "idle");
  assert.equal(result.more, false);
});

test("a campaign with an unreviewed brief is skipped once per scheduled run, with the reason shown", async () => {
  const w = world();
  w.state.campaigns[0].status = "Draft" as WorkspaceState["campaigns"][number]["status"];
  const d = deps(w);
  assert.equal((await runTick(d)).action, "source-skipped");
  assert.equal(w.started.length, 0);
  assert.equal(w.pilots[0].last_error, CAMPAIGN_NOT_READY);
  assert.equal((await runTick(d)).action, "idle");
});

/* ---- routes and kill switch (source contracts) ------------------------------- */

test("turning off stops the work in progress; enabling checks the admins' policy, the campaign and consent", () => {
  const route = readFileSync("src/app/api/agent/autopilot/route.ts", "utf8");
  const disable = route.slice(route.indexOf('if (input.action === "disable")'));
  assert.match(disable, /stopAgentSearches\(svc, \{ workspaceId, campaignId: input\.campaignId \}/);
  assert.match(disable, /stopAgentContacts\(svc, \{ workspaceId, campaignId: input\.campaignId \}, \{ release: true \}\)/);
  const revoke = route.slice(route.indexOf('if (input.action === "revoke")'), route.indexOf("const ws = await readWorkspace"));
  assert.match(revoke, /enabled: false/, "revoking turns the caller's autopilots off");
  assert.match(revoke, /stopAgentContacts\(svc, \{ workspaceId, ownerId: userId \}/);
  const save = route.slice(route.indexOf('if (input.action === "save")'), route.indexOf('if (!existing.data) return json'));
  for (const needle of ["policy.autopilotEnabled", "CAMPAIGN_NOT_READY", "policy.autoSendAllowed", "linkedin_bridge_accounts", "input.consent !== true"]) {
    assert.ok(save.includes(needle), `save checks ${needle}`);
  }
  const overview = readFileSync("src/app/api/agent/overview/route.ts", "utf8");
  assert.match(overview, /if \(auth\.role !== "admin"\) return json/);
  assert.match(overview, /stopAgentSearches\(svc, \{ workspaceId \}/);
  assert.match(overview, /stopAgentContacts\(svc, \{ workspaceId \}, \{ release: false \}\)/);
  const tick = readFileSync("src/app/api/agent/tick/route.ts", "utf8");
  assert.match(tick, /recordHeartbeat\(svc\)/);
});

test("the migration keeps the agent tables server-only and the switch off by default", () => {
  const sql = readFileSync("supabase/migrations/0014_autopilot_product.sql", "utf8");
  assert.match(sql, /autopilot_enabled boolean not null default false/);
  assert.match(sql, /auto_send_allowed boolean not null default false/);
  assert.match(sql, /revoke all on public\.%I from public, anon, authenticated, authenticator/);
  assert.match(sql, /force row level security/);
});
