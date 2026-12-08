/* ============================================================================
   The real dependencies of a tick (src/lib/agents/tick.ts): Supabase
   (service client, every query scoped by workspace), the durable campaign
   sourcing run, the LinkedIn bridge's agent entry point, and server drafting.
   ========================================================================== */

import "server-only";
import { randomUUID } from "node:crypto";
import type { TickDeps, AutopilotRow, MissionRow, AgentOutreachRow } from "../tick";
import { ownerAuthority, type Svc } from "./authority";
import { mutateWorkspace, readWorkspace } from "./workspace";
import { draftLinkedInOutreach } from "./draft";
import { closeSourcingRun, readPolicies } from "./control";
import { serviceUnifiedRepository, loadUnifiedJob, startUnifiedJob, forgetExcludedProfiles } from "@/lib/sourcing/unified-repository";
import { advanceUnifiedRun } from "@/lib/sourcing/unified-run";
import { unifiedProviders } from "@/lib/sourcing/unified-providers";
import { campaignSourcingBasis, orderedSteps, type CampaignSourcingJob } from "@/lib/sourcing/unified-contract";
import { clearDiscoveryCriteria, clearWebSearchDiscovery } from "@/lib/sourcing/provider-egress";
import { webSearchAnthropicConfig } from "@/lib/sourcing/claude-web-search";
import { projectSourcingAgentWorkspace } from "@/lib/sourcing/sourcing-agent-contract";
import { resolveWorkspaceVaultSecret } from "@/lib/ai/vault-secret";
import { aiSpendGate } from "@/lib/ai/spend";
import { linkedInBridgeEnabled } from "@/lib/linkedin-bridge/policy";
import { parseAgentAllowlist } from "../autopilot";
import {
  agentCancelQueued,
  agentContact,
  agentKnownRelationship,
  agentOutboxItem,
  agentQueue,
  agentQueueRunReads,
  agentReadsPending,
  ownerAccount,
} from "@/lib/linkedin-bridge/agent";

export const AUTOPILOT_COLUMNS = "id, workspace_id, campaign_id, owner_id, enabled, mode, schedule, run_hour, timezone, source_limit, contacts_per_run, min_score, last_source_at, last_contact_at, failures, last_error, last_error_at";
export const MISSION_COLUMNS = "id, workspace_id, campaign_id, on_behalf_of, kind, status, sourcing_job_id, summary, started_at, added, reads_until";
export const OUTREACH_COLUMNS = "id, workspace_id, campaign_id, candidate_id, owner_id, mission_id, message_id, state, mode, kind, outbox_id, score, reason, attempts, retry_at, queued_at, created_at, updated_at";

function must<T>(result: { data: T | null; error: unknown }, what: string): T {
  if (result.error || result.data === null) throw new Error(`${what} unavailable.`);
  return result.data;
}

export function tickDeps(svc: Svc): TickDeps {
  const readState = async (workspaceId: string) => (await readWorkspace(svc, workspaceId)).state;

  /** The delegating owner still may source, and the campaign is still readable. */
  const sourcingReader = (row: AutopilotRow) => async () => {
    const auth = await ownerAuthority(svc, row.workspace_id, row.owner_id, "source");
    if (!auth.ok) throw new Error(auth.reason ?? "Sourcing authority changed.");
    const ws = await readWorkspace(svc, row.workspace_id);
    if (projectSourcingAgentWorkspace(ws.state, row.campaign_id).status !== "ok") throw new Error("Campaign authority is unavailable.");
    return ws;
  };

  return {
    now: () => new Date(),
    async autopilots() {
      return must(await svc.from("agent_campaign_autopilots").select(AUTOPILOT_COLUMNS).order("last_source_at", { ascending: true, nullsFirst: true }).limit(500), "Autopilots") as AutopilotRow[];
    },
    policies: (workspaceIds) => readPolicies(svc, workspaceIds),
    async updateAutopilot(row, patch) {
      const { error } = await svc.from("agent_campaign_autopilots").update({ ...patch, updated_at: new Date().toISOString() })
        .eq("id", row.id).eq("workspace_id", row.workspace_id);
      if (error) throw new Error("Autopilot update failed.");
    },
    authority: (workspaceId, userId, scope) => ownerAuthority(svc, workspaceId, userId, scope),
    readState,
    mutateState: (workspaceId, change) => mutateWorkspace(svc, workspaceId, change),
    sourcing: {
      async webSearchReady(state, row) {
        if (!webSearchAnthropicConfig(state.settings)) return false;
        return (await aiSpendGate({ userId: row.owner_id, workspaceId: row.workspace_id })).ok;
      },
      async activeJob(row) {
        const { data, error } = await svc.from("campaign_sourcing_jobs").select("*").eq("workspace_id", row.workspace_id)
          .eq("campaign_id", row.campaign_id).eq("status", "active").maybeSingle();
        if (error) throw new Error("Sourcing runs unavailable.");
        return (data as CampaignSourcingJob | null) ?? null;
      },
      job: (workspaceId, id) => loadUnifiedJob(workspaceId, id),
      async start(row, campaign, plan) {
        for (const source of plan) {
          const cleared = source.source === "WebSearch"
            ? clearWebSearchDiscovery({ query: source.query }, campaign)
            : clearDiscoveryCriteria(source.source === "StackOverflow" ? "Stack Overflow" : "GitHub", { query: source.query }, campaign);
          if (!cleared.ok) return { ok: false, reason: cleared.error };
        }
        const job = await startUnifiedJob({ workspaceId: row.workspace_id, actorId: row.owner_id, campaignId: row.campaign_id,
          requestKey: randomUUID(), snapshot: campaignSourcingBasis(campaign), steps: orderedSteps(plan) });
        // Housekeeping, as a manual launch does: never blocks the run.
        try { await forgetExcludedProfiles(row.workspace_id, row.campaign_id, job.id); } catch { /* next launch */ }
        return { ok: true, job };
      },
      async advance(row, job) {
        const read = sourcingReader(row);
        const repo = serviceUnifiedRepository(row.workspace_id, row.owner_id, read);
        await advanceUnifiedRun(job, repo, unifiedProviders(read, (id) => resolveWorkspaceVaultSecret(row.workspace_id, id, "Anthropic"),
          { userId: row.owner_id, workspaceId: row.workspace_id }));
      },
      close: (job, reason) => closeSourcingRun(svc, job, reason),
      queueReads: (row, job) => agentQueueRunReads(svc, { ...job, actor_id: row.owner_id }),
      readsPending: (row) => agentReadsPending(svc, row.workspace_id, row.owner_id, row.campaign_id),
    },
    missions: {
      async running() {
        return must(await svc.from("agent_missions").select(MISSION_COLUMNS).eq("status", "running").eq("kind", "source")
          .order("started_at", { ascending: true }).limit(200), "Missions") as MissionRow[];
      },
      async create(row, mission) {
        const finished = mission.status !== "running";
        return must(await svc.from("agent_missions").insert({
          workspace_id: row.workspace_id, campaign_id: row.campaign_id, on_behalf_of: row.owner_id,
          kind: mission.kind, status: mission.status, sourcing_job_id: mission.sourcing_job_id ?? null,
          summary: mission.summary ?? null, finished_at: finished ? new Date().toISOString() : null,
        }).select(MISSION_COLUMNS).single(), "Mission") as MissionRow;
      },
      async finish(mission, status, summary, added) {
        const { error } = await svc.from("agent_missions").update({
          status, summary: summary.slice(0, 500), finished_at: new Date().toISOString(), ...(added === undefined ? {} : { added: Math.max(0, added) }),
        }).eq("id", mission.id).eq("workspace_id", mission.workspace_id);
        if (error) throw new Error("Mission update failed.");
      },
      async waitForReads(mission, until) {
        const { error } = await svc.from("agent_missions").update({ reads_until: until, summary: "Reading the new LinkedIn profiles in full before picking." })
          .eq("id", mission.id).eq("workspace_id", mission.workspace_id);
        if (error) throw new Error("Mission update failed.");
      },
    },
    outreach: {
      async open() {
        return must(await svc.from("agent_outreach").select(OUTREACH_COLUMNS).in("state", ["selected", "awaiting_lookup", "drafted", "approved", "queued"])
          .order("created_at", { ascending: true }).limit(500), "Agent outreach") as AgentOutreachRow[];
      },
      async pickedCandidates(row) {
        const data = must(await svc.from("agent_outreach").select("candidate_id").eq("workspace_id", row.workspace_id)
          .eq("campaign_id", row.campaign_id).limit(5000), "Agent outreach") as { candidate_id: string }[];
        return new Set(data.map((r) => r.candidate_id));
      },
      async insert(rows) {
        if (!rows.length) return;
        // The unique (workspace, campaign, candidate) key: a candidate is picked once.
        const { error } = await svc.from("agent_outreach").upsert(rows, { onConflict: "workspace_id,campaign_id,candidate_id", ignoreDuplicates: true });
        if (error) throw new Error("Agent outreach insert failed.");
      },
      async update(row, patch) {
        const { id: _id, created_at: _c, ...rest } = patch as AgentOutreachRow;
        const { error } = await svc.from("agent_outreach").update({ ...rest, updated_at: new Date().toISOString() })
          .eq("id", row.id).eq("workspace_id", row.workspace_id);
        if (error) throw new Error("Agent outreach update failed.");
      },
      async queuedSince(workspaceId, ownerId, since) {
        const { count, error } = await svc.from("agent_outreach").select("id", { count: "exact", head: true })
          .eq("workspace_id", workspaceId).eq("owner_id", ownerId).gte("queued_at", since);
        if (error) throw new Error("Agent outreach unavailable.");
        return count ?? 0;
      },
    },
    linkedin: {
      enabled: () => linkedInBridgeEnabled(),
      allowlist: parseAgentAllowlist(process.env.AGENTS_LINKEDIN_ALLOWLIST),
      async hasAccount(workspaceId, ownerId) {
        return Boolean(await ownerAccount(svc, workspaceId, ownerId));
      },
      async contact(workspaceId, ownerId, candidateId) {
        const account = await ownerAccount(svc, workspaceId, ownerId);
        if (!account) return { ok: false, reason: "The campaign owner has no LinkedIn connected in ARIA." };
        const result = await agentContact(svc, account, candidateId);
        if (!result.ok) return result;
        return { ok: true, relationship: result.contact.relationship, lookupError: result.contact.lookup_error };
      },
      known: (workspaceId, ownerId, candidateId) => agentKnownRelationship(svc, workspaceId, ownerId, candidateId),
      async queue(row, kind, body) {
        const result = await agentQueue(svc, { workspaceId: row.workspace_id, campaignId: row.campaign_id, ownerId: row.owner_id },
          { candidateId: row.candidate_id, kind, body });
        return result.ok ? { ok: true, outboxId: result.item.id } : result;
      },
      cancel: (row) => (row.outbox_id ? agentCancelQueued(svc, row.workspace_id, row.owner_id, row.outbox_id) : Promise.resolve(true)),
      async outbox(row) {
        if (!row.outbox_id) return null;
        const item = await agentOutboxItem(svc, row.workspace_id, row.owner_id, row.outbox_id);
        return item ? { status: item.status, error: item.error, sentAt: item.sent_at } : null;
      },
    },
    async draft({ workspaceId, state, candidateId, kind, ownerId }) {
      const candidate = state.candidates.find((c) => c.id === candidateId);
      const campaign = candidate && state.campaigns.find((c) => c.id === candidate.campaignId);
      if (!candidate || !campaign) return null;
      return draftLinkedInOutreach({ workspaceId, settings: state.settings, skills: state.skills, candidate, campaign, kind,
        actor: { userId: ownerId, workspaceId } });
    },
  };
}
