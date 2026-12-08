/* ============================================================================
   Autopilot controls on the server: the admins' workspace policy, the
   runner's heartbeat, and the kill switch (what turning an autopilot off
   does to the work the agent started). Spec: .scratch/autopilot-product.
   ========================================================================== */

import "server-only";
import { DEFAULT_POLICY, type WorkspacePolicy } from "../autopilot-model";
import { agentCancelQueued } from "@/lib/linkedin-bridge/agent";
import { mutateWorkspace } from "./workspace";
import type { Svc } from "./authority";
import { jobStatus, type CampaignSourcingJob } from "@/lib/sourcing/unified-contract";
import { loadUnifiedJob } from "@/lib/sourcing/unified-repository";

interface PolicyRow {
  workspace_id: string;
  autopilot_enabled: boolean;
  auto_send_allowed: boolean;
  daily_contact_cap: number;
}

const POLICY_COLUMNS = "workspace_id, autopilot_enabled, auto_send_allowed, daily_contact_cap";

function fromRow(row: PolicyRow): WorkspacePolicy {
  return { autopilotEnabled: row.autopilot_enabled === true, autoSendAllowed: row.auto_send_allowed === true, dailyContactCap: row.daily_contact_cap };
}

/** The workspace's policy; the defaults (off) when no admin set one. Throws when unreadable. */
export async function readPolicy(svc: Svc, workspaceId: string): Promise<WorkspacePolicy> {
  const { data, error } = await svc.from("agent_workspace_policies").select(POLICY_COLUMNS).eq("workspace_id", workspaceId).maybeSingle();
  if (error) throw new Error("Autopilot policy unavailable.");
  return data ? fromRow(data as PolicyRow) : { ...DEFAULT_POLICY };
}

export async function readPolicies(svc: Svc, workspaceIds: string[]): Promise<Map<string, WorkspacePolicy>> {
  const { data, error } = await svc.from("agent_workspace_policies").select(POLICY_COLUMNS).in("workspace_id", workspaceIds);
  if (error) throw new Error("Autopilot policies unavailable.");
  return new Map(((data ?? []) as PolicyRow[]).map((row) => [row.workspace_id, fromRow(row)]));
}

export async function savePolicy(svc: Svc, workspaceId: string, userId: string, policy: WorkspacePolicy): Promise<void> {
  const { error } = await svc.from("agent_workspace_policies").upsert({
    workspace_id: workspaceId,
    autopilot_enabled: policy.autopilotEnabled,
    auto_send_allowed: policy.autoSendAllowed,
    daily_contact_cap: policy.dailyContactCap,
    updated_by: userId,
    updated_at: new Date().toISOString(),
  }, { onConflict: "workspace_id" });
  if (error) throw new Error("Autopilot policy could not be saved.");
}

/* ---- runner heartbeat -------------------------------------------------------- */

export async function recordHeartbeat(svc: Svc, at = new Date()): Promise<void> {
  const iso = at.toISOString();
  const { error } = await svc.from("agent_runner_status").upsert({ id: 1, last_tick_at: iso, updated_at: iso }, { onConflict: "id" });
  if (error) console.error("[agents] heartbeat not recorded", error.code);
}

export async function runnerSeenAt(svc: Svc): Promise<string | null> {
  const { data, error } = await svc.from("agent_runner_status").select("last_tick_at").eq("id", 1).maybeSingle();
  if (error) return null;
  return (data?.last_tick_at as string | null | undefined) ?? null;
}

/* ---- kill switch ------------------------------------------------------------- */

export interface StopScope {
  workspaceId: string;
  campaignId?: string;
  ownerId?: string;
}

export interface StopOutcome {
  /** Picks not acted on yet, released (the candidate can be picked again later). */
  released: number;
  /** LinkedIn writes cancelled before they left; their messages wait for approval. */
  cancelled: number;
  /** Writes already being sent: they leave. */
  leaving: number;
}

/**
 * Stop what the agent started and has not finished, in a scope:
 * - `release`: picks not drafted yet (selected, waiting for a look-up) are
 *   removed, so nothing burns them (turned off by the owner);
 *   without it they stay and resume later (paused by an admin);
 * - LinkedIn writes the agent queued that have not started sending are
 *   cancelled; their messages go back to the approval queue ("Needs
 *   Approval"), where a person decides.
 */
export async function stopAgentContacts(svc: Svc, scope: StopScope, options: { release: boolean }): Promise<StopOutcome> {
  const outcome: StopOutcome = { released: 0, cancelled: 0, leaving: 0 };
  const filters: [string, string][] = [["workspace_id", scope.workspaceId]];
  if (scope.campaignId) filters.push(["campaign_id", scope.campaignId]);
  if (scope.ownerId) filters.push(["owner_id", scope.ownerId]);

  if (options.release) {
    let release = svc.from("agent_outreach").delete().in("state", ["selected", "awaiting_lookup"]);
    for (const [column, value] of filters) release = release.eq(column, value);
    const { data, error } = await release.select("id");
    if (error) throw new Error("Agent picks could not be released.");
    outcome.released = (data ?? []).length;
  }

  let pending = svc.from("agent_outreach").select("id, owner_id, outbox_id, message_id").eq("state", "queued");
  for (const [column, value] of filters) pending = pending.eq(column, value);
  const { data: queued, error } = await pending.limit(500);
  if (error) throw new Error("Agent contacts unavailable.");
  const back: string[] = [];
  for (const row of (queued ?? []) as { id: string; owner_id: string; outbox_id: string | null; message_id: string | null }[]) {
    const cancelled = row.outbox_id ? await agentCancelQueued(svc, scope.workspaceId, row.owner_id, row.outbox_id) : true;
    if (!cancelled) {
      outcome.leaving++;
      continue;
    }
    const { error: updateError } = await svc.from("agent_outreach").update({
      state: "drafted", mode: "review", outbox_id: null, updated_at: new Date().toISOString(),
      reason: "Cancelled before it left LinkedIn: the message waits for your approval.",
    }).eq("id", row.id).eq("workspace_id", scope.workspaceId).eq("state", "queued");
    if (updateError) throw new Error("Agent contact could not be updated.");
    outcome.cancelled++;
    if (row.message_id) back.push(row.message_id);
  }
  if (back.length) {
    await mutateWorkspace(svc, scope.workspaceId, (state) => {
      const ids = new Set(back);
      if (!state.outreach.some((m) => ids.has(m.id) && m.status === "Pending Manual Send")) return null;
      return {
        ...state,
        outreach: state.outreach.map((m) => (ids.has(m.id) && m.status === "Pending Manual Send" ? { ...m, status: "Needs Approval" as const, approvedBy: null } : m)),
      };
    });
  }
  return outcome;
}

/* ---- searches ------------------------------------------------------------------ */

/**
 * Close an active durable run nobody is advancing (the same transition as a
 * manual close): sources not started fail, sources in flight become
 * uncertain. False when a step holds the claim right now, or someone moved
 * the run first.
 */
export async function closeSourcingRun(svc: Svc, job: CampaignSourcingJob, reason: string): Promise<boolean> {
  if (job.status !== "active") return true;
  if (job.claim_until && Date.parse(job.claim_until) > Date.now()) return false;
  const steps = job.steps.map((step) => ["queued", "starting", "running"].includes(step.status)
    ? { ...step, status: step.status === "queued" ? "failed" as const : "uncertain" as const,
      error: `${reason} ${step.status === "queued" ? "This source did not start." : "This source did not finish."}`.slice(0, 300) }
    : step);
  const { data, error } = await svc.from("campaign_sourcing_jobs").update({ status: jobStatus(steps), steps, revision: job.revision + 1 })
    .eq("workspace_id", job.workspace_id).eq("id", job.id).eq("revision", job.revision).eq("status", "active").select("id");
  if (error) throw new Error("Sourcing run could not be closed.");
  return Array.isArray(data) && data.length === 1;
}

/**
 * Stop the autopilot searches running in a scope now (turned off, revoked,
 * workspace paused), so a campaign's run never stays active behind an
 * autopilot that is off. A run being advanced this second is left to the
 * runner, which stops it on its next tick.
 */
export async function stopAgentSearches(svc: Svc, scope: StopScope, reason: string): Promise<number> {
  let query = svc.from("agent_missions").select("id, sourcing_job_id, added").eq("workspace_id", scope.workspaceId).eq("kind", "source").eq("status", "running");
  if (scope.campaignId) query = query.eq("campaign_id", scope.campaignId);
  if (scope.ownerId) query = query.eq("on_behalf_of", scope.ownerId);
  const { data, error } = await query.limit(200);
  if (error) throw new Error("Missions unavailable.");
  let stopped = 0;
  for (const mission of (data ?? []) as { id: string; sourcing_job_id: string | null; added: number }[]) {
    const job = mission.sourcing_job_id ? await loadUnifiedJob(scope.workspaceId, mission.sourcing_job_id) : null;
    if (job && !(await closeSourcingRun(svc, job, reason))) continue;
    const added = job ? job.steps.reduce((n, s) => n + s.added, 0) : mission.added;
    const { error: finishError } = await svc.from("agent_missions").update({
      status: "stopped", added, finished_at: new Date().toISOString(),
      summary: `${reason} ${added} candidate${added === 1 ? "" : "s"} added before it stopped.`.slice(0, 500),
    }).eq("id", mission.id).eq("workspace_id", scope.workspaceId).eq("status", "running");
    if (finishError) throw new Error("Mission update failed.");
    stopped++;
  }
  return stopped;
}
