import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isSameOriginRequest } from "@/lib/api/same-origin-json";
import { validateBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitKey } from "@/lib/rate-limit";
import { prodFailClosed, supabaseEnabled } from "@/lib/supabase/config";
import { getServiceSupabase } from "@/lib/supabase/server";
import { INVITATION_TOKEN } from "@/lib/users/model";
import { UsersError, acceptInvitation, checkInvitation } from "@/lib/users/server";

/* The invitation page (public: the invited person has no session yet).
 * "check": is this link usable, and for which email. "accept": set the
 * password (single use). The token proves the invitation; it is 32 random
 * bytes and only its hash is stored. Spec: .scratch/users-admin/spec.md. */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Token = z.string().regex(INVITATION_TOKEN);
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("check"), token: Token }).strict(),
  z.object({ action: z.literal("accept"), token: Token, password: z.string().min(1).max(200) }).strict(),
]);

const json = (body: Record<string, unknown>, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });

export async function POST(req: NextRequest) {
  const prodBlock = prodFailClosed();
  if (prodBlock) return prodBlock;
  if (!supabaseEnabled) return json({ ok: false, error: "Invitations need the Supabase backend." }, 503);
  if (!isSameOriginRequest(req)) return json({ ok: false, error: "Cross-origin request refused." }, 403);
  const rl = await checkRateLimit(rateLimitKey(req, "auth-invite"), { windowMs: 60_000, max: 20 });
  if (!rl.ok) return json({ ok: false, error: "Too many attempts. Wait a minute and try again." }, 429);
  const parsed = await validateBody(req, Body, { maxBytes: 1_000 });
  if (!parsed.ok) return parsed.response;
  const svc = getServiceSupabase();
  if (!svc) return json({ ok: false, error: "Invitations are unavailable right now." }, 503);
  try {
    if (parsed.data.action === "check") return json({ ok: true, ...(await checkInvitation(svc, parsed.data.token)) });
    const accepted = await acceptInvitation(svc, parsed.data.token, parsed.data.password);
    return json({ ok: true, email: accepted.email, role: accepted.role });
  } catch (err) {
    if (err instanceof UsersError) return json({ ok: false, error: err.message }, err.status);
    console.error(JSON.stringify({ event: "invitation_failed", error: err instanceof Error ? err.name : "unknown" }));
    return json({ ok: false, error: "Invitations are unavailable right now." }, 503);
  }
}
