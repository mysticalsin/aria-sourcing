import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getServerSupabase } from "@/lib/supabase/server";
import { prodFailClosed, supabaseEnabled } from "@/lib/supabase/config";
import { isSameOriginRequest } from "@/lib/api/same-origin-json";
import { validateBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitKey, tooManyRequests } from "@/lib/rate-limit";
import { can } from "@/lib/rbac";
import type { Role } from "@/lib/types";
import { serviceClient } from "@/lib/agents/server/authority";
import { readPolicy, savePolicy, stopAgentContacts, stopAgentSearches } from "@/lib/agents/server/control";
import { autopilotOverview } from "@/lib/agents/server/view";
import { DAILY_CONTACT_CAP_MAX } from "@/lib/agents/autopilot-model";

/* ============================================================================
   The Autopilot page (.scratch/autopilot-product/spec.md).

   GET   every autopilot of the workspace with its status, recent searches and
         picks, the admins' policy and whether the agents service runs.
   POST  admins only: the workspace policy. Turning autopilots off stops every
         running search; turning autopilots or automatic sending off cancels
         the LinkedIn writes the agent queued that have not left (they go
         back to the approval queue). Picks not acted on wait for "on" again.
   ========================================================================== */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({
  action: z.literal("policy"),
  autopilotEnabled: z.boolean(),
  autoSendAllowed: z.boolean(),
  dailyContactCap: z.number().int().min(1).max(DAILY_CONTACT_CAP_MAX),
}).strict();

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
  const rl = await checkRateLimit(rateLimitKey(req, "agent-overview", user.id), { max: 60, windowMs: 60_000 });
  return { svc, userId: user.id, workspaceId: workspace.data, role: role.data as Role, limited: rl.ok ? null : rl.retryAfterSec };
}

export async function GET(req: NextRequest) {
  const auth = await caller(req);
  if (!auth || !can(auth.role, "outreach")) return json({ ok: false, error: "Sign in with outreach permission." }, 403);
  if (auth.limited !== null) return tooManyRequests(auth.limited);
  try {
    const overview = await autopilotOverview(auth.svc, { workspaceId: auth.workspaceId, userId: auth.userId });
    return json({ ok: true, ...overview, permissions: { admin: auth.role === "admin", source: can(auth.role, "source") } });
  } catch (cause) {
    console.error("[agents] overview failed", cause instanceof Error ? cause.message : "error");
    return json({ ok: false, error: "Autopilot unavailable. Check database migrations (0009, 0014)." }, 503);
  }
}

export async function POST(req: NextRequest) {
  const auth = await caller(req);
  if (!auth) return json({ ok: false, error: "Sign in first." }, 403);
  if (auth.role !== "admin") return json({ ok: false, error: "Only admins can change Autopilot for the workspace." }, 403);
  if (!isSameOriginRequest(req)) return json({ ok: false, error: "Cross-origin request refused." }, 403);
  if (auth.limited !== null) return tooManyRequests(auth.limited);
  const parsed = await validateBody(req, Body, { maxBytes: 1_000 });
  if (!parsed.ok) return parsed.response;
  const next = { autopilotEnabled: parsed.data.autopilotEnabled, autoSendAllowed: parsed.data.autoSendAllowed, dailyContactCap: parsed.data.dailyContactCap };
  const { svc, workspaceId, userId } = auth;
  try {
    const before = await readPolicy(svc, workspaceId);
    await savePolicy(svc, workspaceId, userId, next);
    let stoppedSearches = 0;
    let cancelled = 0;
    let leaving = 0;
    if (before.autopilotEnabled && !next.autopilotEnabled) {
      stoppedSearches = await stopAgentSearches(svc, { workspaceId }, "Stopped: an admin paused autopilots for the workspace.");
    }
    const sendingWasPossible = before.autopilotEnabled && before.autoSendAllowed;
    const sendingIsPossible = next.autopilotEnabled && next.autoSendAllowed;
    if (sendingWasPossible && !sendingIsPossible) {
      const stopped = await stopAgentContacts(svc, { workspaceId }, { release: false });
      cancelled = stopped.cancelled;
      leaving = stopped.leaving;
    }
    return json({ ok: true, policy: next, stoppedSearches, cancelled, leaving });
  } catch (cause) {
    console.error("[agents] policy change failed", cause instanceof Error ? cause.message : "error");
    return json({ ok: false, error: "Autopilot settings could not be saved. Check database migrations (0014)." }, 503);
  }
}
