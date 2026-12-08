/* ============================================================================
   What the campaign card and the Autopilot page show: every autopilot of a
   workspace (or one campaign's), with why it may not do its job right now,
   its recent searches and picks, the admins' policy and whether the agents
   service is checking in. Candidate and campaign names are not sent: the
   page has them, under its confidentiality rules.
   ========================================================================== */

import "server-only";
import {
  CAMPAIGN_NOT_READY,
  type AgentContactState,
  type AutopilotMode,
  type AutopilotSchedule,
  type AutopilotServerState,
  type AutopilotView,
  type ContactView,
  type MissionView,
  type WorkspacePolicy,
} from "../autopilot-model";
import { agentsEnabled, type Svc } from "./authority";
import { readPolicy, runnerSeenAt } from "./control";
import { readWorkspace } from "./workspace";
import { linkedInBridgeEnabled } from "@/lib/linkedin-bridge/policy";
import { parseAgentAllowlist } from "../autopilot";
import { campaignAllowsLiveSourcing } from "@/lib/sourcing/campaign-lifecycle";
import { evaluateNeedReadiness } from "@/lib/needs/readiness";
import type { Campaign } from "@/lib/types";

export interface AutopilotOverview {
  server: AutopilotServerState;
  policy: WorkspacePolicy;
  autopilots: AutopilotView[];
  missions: MissionView[];
  contacts: ContactView[];
  /** The viewer's own LinkedIn pairing and delegation. */
  viewer: { linkedinConnected: boolean; delegationActive: boolean };
}

interface PilotRow {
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
  approved_at: string;
  last_source_at: string | null;
  last_contact_at: string | null;
  failures: number;
  last_error: string | null;
}

function campaignProblem(campaign: Campaign | undefined): string | null {
  if (!campaign) return "The campaign was deleted.";
  if (!campaignAllowsLiveSourcing(campaign.status) || !evaluateNeedReadiness(campaign.jobAnalysis).ready) return CAMPAIGN_NOT_READY;
  return null;
}

function unavailable(what: string): never {
  throw new Error(`${what} unavailable. Check database migrations (0009, 0014).`);
}

export async function autopilotOverview(svc: Svc, input: { workspaceId: string; userId: string; campaignId?: string }): Promise<AutopilotOverview> {
  const { workspaceId, userId, campaignId } = input;
  const pilotsQuery = svc.from("agent_campaign_autopilots")
    .select("campaign_id, owner_id, enabled, mode, schedule, run_hour, timezone, source_limit, contacts_per_run, min_score, approved_at, last_source_at, last_contact_at, failures, last_error")
    .eq("workspace_id", workspaceId);
  const missionsQuery = svc.from("agent_missions").select("id, campaign_id, kind, status, summary, started_at, finished_at, added").eq("workspace_id", workspaceId);
  const runningQuery = svc.from("agent_missions").select("campaign_id").eq("workspace_id", workspaceId).eq("status", "running");
  const contactsQuery = svc.from("agent_outreach").select("campaign_id, candidate_id, state, mode, kind, score, reason, created_at, updated_at").eq("workspace_id", workspaceId);
  const openQuery = svc.from("agent_outreach").select("campaign_id, state").eq("workspace_id", workspaceId).in("state", ["selected", "awaiting_lookup", "queued", "drafted"]);
  const [policy, seenAt, pilots, missions, running, contacts, open, ownAccount, ownDelegation, workspace] = await Promise.all([
    readPolicy(svc, workspaceId),
    runnerSeenAt(svc),
    (campaignId ? pilotsQuery.eq("campaign_id", campaignId) : pilotsQuery).limit(200),
    (campaignId ? missionsQuery.eq("campaign_id", campaignId) : missionsQuery).order("started_at", { ascending: false }).limit(campaignId ? 12 : 60),
    (campaignId ? runningQuery.eq("campaign_id", campaignId) : runningQuery).limit(200),
    (campaignId ? contactsQuery.eq("campaign_id", campaignId) : contactsQuery).order("updated_at", { ascending: false }).limit(campaignId ? 40 : 150),
    (campaignId ? openQuery.eq("campaign_id", campaignId) : openQuery).limit(2000),
    svc.from("linkedin_bridge_accounts").select("id").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle(),
    svc.from("agent_delegations").select("revoked_at").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle(),
    readWorkspace(svc, workspaceId),
  ]);
  if (pilots.error) unavailable("Autopilots");
  if (missions.error || running.error) unavailable("Autopilot searches");
  if (contacts.error || open.error) unavailable("Autopilot contacts");
  if (ownAccount.error || ownDelegation.error) unavailable("LinkedIn pairing");

  const rows = (pilots.data ?? []) as PilotRow[];
  const owners = [...new Set(rows.map((r) => r.owner_id))];
  const [profiles, accounts, delegations] = owners.length
    ? await Promise.all([
      svc.from("profiles").select("id, full_name, email").in("id", owners),
      svc.from("linkedin_bridge_accounts").select("user_id").eq("workspace_id", workspaceId).in("user_id", owners),
      svc.from("agent_delegations").select("user_id, revoked_at").eq("workspace_id", workspaceId).in("user_id", owners),
    ])
    : [{ data: [], error: null }, { data: [], error: null }, { data: [], error: null }];
  if (profiles.error || accounts.error || delegations.error) unavailable("Autopilot owners");
  const names = new Map(((profiles.data ?? []) as { id: string; full_name: string | null; email: string | null }[]).map((p) => [p.id, p.full_name || p.email || "A teammate"]));
  const paired = new Set(((accounts.data ?? []) as { user_id: string }[]).map((a) => a.user_id));
  const delegated = new Set(((delegations.data ?? []) as { user_id: string; revoked_at: string | null }[]).filter((d) => d.revoked_at === null).map((d) => d.user_id));
  const runningCampaigns = new Set(((running.data ?? []) as { campaign_id: string }[]).map((m) => m.campaign_id));
  const openRows = (open.data ?? []) as { campaign_id: string; state: AgentContactState }[];
  const bridgeEnabled = linkedInBridgeEnabled();

  const autopilots: AutopilotView[] = rows.map((row) => {
    const campaign = workspace.state.campaigns.find((c) => c.id === row.campaign_id);
    const problem = campaignProblem(campaign);
    // A skip about the campaign is shown live (it clears as soon as the
    // campaign is fixed); an error or another skip until the next good run.
    const lastError = row.last_error && row.last_error !== CAMPAIGN_NOT_READY ? row.last_error : null;
    let attention = !delegated.has(row.owner_id) ? "The owner stopped the agents acting for them: turn the autopilot on again to resume." : problem ?? lastError;
    if (!attention && row.mode === "auto") {
      if (!policy.autoSendAllowed) attention = "Automatic sending is off for the workspace: messages wait for approval.";
      else if (!bridgeEnabled) attention = "The LinkedIn bridge is off on this server: messages wait for approval.";
      else if (!paired.has(row.owner_id)) attention = "The owner's LinkedIn is not connected in ARIA: messages wait for approval.";
    }
    const mine = openRows.filter((r) => r.campaign_id === row.campaign_id);
    return {
      campaignId: row.campaign_id,
      enabled: row.enabled,
      mine: row.owner_id === userId,
      ownerName: row.owner_id === userId ? "you" : names.get(row.owner_id) ?? "A teammate",
      mode: row.mode,
      schedule: row.schedule,
      runHour: row.run_hour,
      timezone: row.timezone,
      sourceLimit: row.source_limit,
      contactsPerRun: row.contacts_per_run,
      minScore: row.min_score,
      approvedAt: row.approved_at,
      lastSourceAt: row.last_source_at,
      lastContactAt: row.last_contact_at,
      working: row.enabled && (runningCampaigns.has(row.campaign_id) || mine.some((r) => r.state !== "drafted")),
      attention: row.enabled ? attention : null,
      waiting: mine.filter((r) => r.state === "drafted").length,
    };
  });

  return {
    server: {
      agentsEnabled: agentsEnabled(),
      runnerSeenAt: seenAt,
      bridgeEnabled,
      // Only the count: the allowed profiles stay on the server.
      allowlistSize: parseAgentAllowlist(process.env.AGENTS_LINKEDIN_ALLOWLIST)?.size ?? null,
    },
    policy,
    autopilots,
    missions: ((missions.data ?? []) as { id: string; campaign_id: string; kind: "source" | "contact"; status: string; summary: string | null; started_at: string; finished_at: string | null; added: number }[])
      .map((m) => ({ id: m.id, campaignId: m.campaign_id, kind: m.kind, status: m.status, summary: m.summary, startedAt: m.started_at, finishedAt: m.finished_at, added: m.added ?? 0 })),
    contacts: ((contacts.data ?? []) as { campaign_id: string; candidate_id: string; state: AgentContactState; mode: "review" | "auto"; kind: "message" | "invitation" | null; score: number | null; reason: string | null; created_at: string; updated_at: string }[])
      .map((c) => ({ campaignId: c.campaign_id, candidateId: c.candidate_id, state: c.state, mode: c.mode, kind: c.kind, score: c.score, reason: c.reason, createdAt: c.created_at, updatedAt: c.updated_at })),
    viewer: { linkedinConnected: Boolean(ownAccount.data), delegationActive: Boolean(ownDelegation.data && ownDelegation.data.revoked_at === null) },
  };
}
