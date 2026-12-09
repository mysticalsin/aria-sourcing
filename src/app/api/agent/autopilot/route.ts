import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getServerSupabase } from "@/lib/supabase/server";
import { prodFailClosed, supabaseEnabled } from "@/lib/supabase/config";
import { isSameOriginRequest } from "@/lib/api/same-origin-json";
import { validateBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitKey, tooManyRequests } from "@/lib/rate-limit";
import { can } from "@/lib/rbac";
import type { Role } from "@/lib/types";
import { serviceClient, type Svc } from "@/lib/agents/server/authority";
import { readWorkspace } from "@/lib/agents/server/workspace";
import { readPolicy, stopAgentContacts, stopAgentSearches } from "@/lib/agents/server/control";
import { autopilotOverview } from "@/lib/agents/server/view";
import { linkedInBridgeEnabled } from "@/lib/linkedin-bridge/policy";
import { AUTOPILOT_MODES, AUTOPILOT_SCHEDULES, CAMPAIGN_NOT_READY, isValidTimeZone } from "@/lib/agents/autopilot-model";
import { campaignAllowsLiveSourcing } from "@/lib/sourcing/campaign-lifecycle";
import { evaluateNeedReadiness } from "@/lib/needs/readiness";

/* ============================================================================
   A campaign's autopilot, for the signed-in user (ADR 0002; product rules in
   .scratch/autopilot-product/spec.md).

   GET  ?campaignId=  the campaign's autopilot with its status, the admins'
                      policy, the server state, recent searches and picks.
   POST save          the caller turns it on (or changes it) and becomes its
                      owner: mode, schedule, depth, contacts per run, minimum
                      score. Automatic contact needs the admins' permission, a
                      paired LinkedIn and the caller's consent; the standing
                      approval is the saved row.
        disable       the owner (or an admin) turns it off: the search stops,
                      picks not acted on are released, LinkedIn writes queued
                      by the agent that have not left go back to approval.
        run-now       the next tick searches this campaign.
        revoke        the caller withdraws every delegation: all their
                      autopilots are turned off the same way.
   ========================================================================== */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const campaignId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/);
const Settings = z.object({
  mode: z.enum(AUTOPILOT_MODES),
  schedule: z.enum(AUTOPILOT_SCHEDULES),
  runHour: z.number().int().min(0).max(23),
  timezone: z.string().min(1).max(64).refine(isValidTimeZone, "Unknown time zone."),
  sourceLimit: z.number().int().min(1).max(20),
  contactsPerRun: z.number().int().min(1).max(5),
  minScore: z.number().int().min(0).max(100),
}).strict();
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), campaignId, settings: Settings, consent: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("disable"), campaignId }).strict(),
  z.object({ action: z.literal("run-now"), campaignId }).strict(),
  z.object({ action: z.literal("revoke") }).strict(),
]);

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function caller(req: NextRequest) {
  if (prodFailClosed() || !supabaseEnabled) return null;
  const session = await getServerSupabase();
  if (!session) return null;
  const { data: { user } } = await session.auth.getUser();
  if (!user) return null;
  const [role, workspace] = await Promise.all([session.rpc("current_profile_role"), session.rpc("current_workspace_id")]);
  if (role.error || workspace.error || typeof workspace.data !== "string") return null;
  const svc = serviceClient();
  if (!svc) return null;
  const rl = await checkRateLimit(rateLimitKey(req, "agent-autopilot", user.id), { max: 60, windowMs: 60_000 });
  return { svc, userId: user.id, workspaceId: workspace.data, role: role.data as Role, limited: rl.ok ? null : rl.retryAfterSec };
}

async function profileName(svc: Svc, userId: string) {
  const { data } = await svc.from("profiles").select("full_name, email").eq("id", userId).maybeSingle();
  return String(data?.full_name || data?.email || "Another user");
}

export async function GET(req: NextRequest) {
  const auth = await caller(req);
  if (!auth || !can(auth.role, "outreach")) return json({ ok: false, error: "Sign in with outreach permission." }, 403);
  if (auth.limited !== null) return tooManyRequests(auth.limited);
  const id = campaignId.safeParse(req.nextUrl.searchParams.get("campaignId"));
  if (!id.success) return json({ ok: false, error: "Invalid campaign." }, 400);
  try {
    const overview = await autopilotOverview(auth.svc, { workspaceId: auth.workspaceId, userId: auth.userId, campaignId: id.data });
    return json({
      ok: true,
      ...overview,
      autopilot: overview.autopilots[0] ?? null,
      permissions: { admin: auth.role === "admin", source: can(auth.role, "source") },
    });
  } catch (cause) {
    console.error("[agents] autopilot view failed", cause instanceof Error ? cause.message : "error");
    return json({ ok: false, error: "Autopilot unavailable. Check database migrations (0009, 0014)." }, 503);
  }
}

export async function POST(req: NextRequest) {
  const auth = await caller(req);
  if (!auth || !can(auth.role, "outreach")) return json({ ok: false, error: "Sign in with outreach permission." }, 403);
  if (!isSameOriginRequest(req)) return json({ ok: false, error: "Cross-origin request refused." }, 403);
  if (auth.limited !== null) return tooManyRequests(auth.limited);
  const parsed = await validateBody(req, Body, { maxBytes: 2_000 });
  if (!parsed.ok) return parsed.response;
  const input = parsed.data;
  const { svc, workspaceId, userId, role } = auth;
  const now = new Date().toISOString();
  try {
    if (input.action === "revoke") {
      const { error } = await svc.from("agent_delegations").update({ revoked_at: now, updated_at: now })
        .eq("workspace_id", workspaceId).eq("user_id", userId);
      if (error) throw new Error("revoke");
      // "Stop all agents acting for me" means it: every autopilot of the
      // caller is off, its search stopped, its unsent writes back to approval.
      const { error: offError } = await svc.from("agent_campaign_autopilots").update({ enabled: false, updated_at: now })
        .eq("workspace_id", workspaceId).eq("owner_id", userId);
      if (offError) throw new Error("revoke");
      await stopAgentSearches(svc, { workspaceId, ownerId: userId }, "Stopped: you withdrew the agents.");
      const stopped = await stopAgentContacts(svc, { workspaceId, ownerId: userId }, { release: true });
      return json({ ok: true, ...stopped });
    }

    const ws = await readWorkspace(svc, workspaceId);
    const campaign = ws.state.campaigns.find((c) => c.id === input.campaignId);
    if (!campaign) return json({ ok: false, error: "Campaign not found." }, 404);
    const existing = await svc.from("agent_campaign_autopilots").select("owner_id, enabled, mode")
      .eq("workspace_id", workspaceId).eq("campaign_id", input.campaignId).maybeSingle();
    if (existing.error) throw new Error("read");
    const ownedByOther = Boolean(existing.data && existing.data.owner_id !== userId);
    const administrator = role === "admin";
    const policy = await readPolicy(svc, workspaceId);

    if (input.action === "save") {
      if (!can(role, "source")) return json({ ok: false, error: "Sourcing permission required." }, 403);
      if (!policy.autopilotEnabled) return json({ ok: false, error: "Autopilot is off for this workspace. An admin can turn it on in Autopilot." }, 409);
      if (ownedByOther && existing.data?.enabled) {
        return json({ ok: false, error: `${await profileName(svc, String(existing.data.owner_id))} runs this campaign's autopilot. They (or an admin) must turn it off first.` }, 409);
      }
      if (!campaignAllowsLiveSourcing(campaign.status) || !evaluateNeedReadiness(campaign.jobAnalysis).ready) {
        return json({ ok: false, error: CAMPAIGN_NOT_READY }, 409);
      }
      const s = input.settings;
      if (s.mode === "auto") {
        if (!policy.autoSendAllowed) return json({ ok: false, error: "Automatic sending is not allowed in this workspace. Choose \"Find and prepare messages\", or ask an admin." }, 409);
        if (!linkedInBridgeEnabled()) return json({ ok: false, error: "The LinkedIn bridge is off on this server: automatic contact is not possible." }, 409);
        const account = await svc.from("linkedin_bridge_accounts").select("id").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
        if (account.error) throw new Error("account");
        if (!account.data) return json({ ok: false, error: "Connect your LinkedIn in Settings > Integrations before turning on automatic contact." }, 409);
        if (input.consent !== true) return json({ ok: false, error: "Tick the approval to let the autopilot send from your LinkedIn." }, 400);
      }
      // A mode with less autonomy than before stops what the old one started.
      const previous = existing.data?.enabled ? existing.data.mode as string : null;
      if (previous === "auto" && s.mode !== "auto") await stopAgentContacts(svc, { workspaceId, campaignId: input.campaignId }, { release: false });
      if (previous && previous !== "source" && s.mode === "source") await stopAgentContacts(svc, { workspaceId, campaignId: input.campaignId }, { release: true });
      const pilot = await svc.from("agent_campaign_autopilots").upsert({
        workspace_id: workspaceId, campaign_id: input.campaignId, owner_id: userId, enabled: true,
        mode: s.mode, schedule: s.schedule, run_hour: s.runHour, timezone: s.timezone,
        source_limit: s.sourceLimit, contacts_per_run: s.contactsPerRun, min_score: s.minScore,
        failures: 0, last_error: null, last_error_at: null, approved_at: now, updated_at: now,
      }, { onConflict: "workspace_id,campaign_id" });
      if (pilot.error) throw new Error("save");
      const delegation = await svc.from("agent_delegations").upsert({
        workspace_id: workspaceId, user_id: userId, scopes: ["source", "draft", "queue_linkedin"],
        granted_at: now, revoked_at: null, updated_at: now,
      }, { onConflict: "workspace_id,user_id" });
      if (delegation.error) throw new Error("delegate");
      return json({ ok: true });
    }

    if (!existing.data) return json({ ok: false, error: "This campaign has no autopilot." }, 404);
    if (ownedByOther && !administrator) return json({ ok: false, error: "Only the campaign's autopilot owner or an admin can change it." }, 403);
    if (input.action === "disable") {
      const { error } = await svc.from("agent_campaign_autopilots").update({ enabled: false, updated_at: now })
        .eq("workspace_id", workspaceId).eq("campaign_id", input.campaignId);
      if (error) throw new Error("update");
      await stopAgentSearches(svc, { workspaceId, campaignId: input.campaignId }, "Stopped: the autopilot was turned off.");
      const stopped = await stopAgentContacts(svc, { workspaceId, campaignId: input.campaignId }, { release: true });
      return json({ ok: true, ...stopped });
    }
    if (!existing.data.enabled) return json({ ok: false, error: "Turn the autopilot on first." }, 409);
    if (!policy.autopilotEnabled) return json({ ok: false, error: "Autopilot is off for this workspace." }, 409);
    const { error } = await svc.from("agent_campaign_autopilots").update({ last_source_at: null, failures: 0, last_error: null, last_error_at: null, updated_at: now })
      .eq("workspace_id", workspaceId).eq("campaign_id", input.campaignId);
    if (error) throw new Error("update");
    return json({ ok: true });
  } catch (cause) {
    console.error("[agents] autopilot change failed", cause instanceof Error ? cause.message : "error");
    return json({ ok: false, error: "Autopilot could not be saved. Check database migrations (0009, 0014)." }, 503);
  }
}
