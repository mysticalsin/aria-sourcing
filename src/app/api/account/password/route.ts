import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { validateBody } from "@/lib/api/validate";
import { checkRateLimit } from "@/lib/rate-limit";
import { AccountError, changePassword, requireAccount } from "@/lib/account/server";

/* Change my password: the current one is checked first (GoTrue sign-in),
 * at most 5 attempts in 15 minutes. Owner 2026-12-08. */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({ current: z.string().min(1).max(200), next: z.string().min(1).max(200) }).strict();

const json = (body: Record<string, unknown>, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: NextRequest) {
  const auth = await requireAccount(req, { mutation: true });
  if (!auth.ok) return auth.response;
  // Per account, whatever the address: guessing the current password from many IPs gets no more tries.
  const rl = await checkRateLimit(`account-password:${auth.ctx.userId}`, { windowMs: 15 * 60_000, max: 5 });
  if (!rl.ok) return json({ ok: false, error: "Too many attempts. Wait 15 minutes and try again." }, 429);
  const parsed = await validateBody(req, Body, { maxBytes: 1_000 });
  if (!parsed.ok) return parsed.response;
  try {
    await changePassword(auth.ctx, parsed.data.current, parsed.data.next);
    return json({ ok: true });
  } catch (err) {
    if (err instanceof AccountError) return json({ ok: false, error: err.message }, err.status);
    console.error(JSON.stringify({ event: "account_password_failed", error: err instanceof Error ? err.name : "unknown" }));
    return json({ ok: false, error: "The password could not be changed. Try again." }, 503);
  }
}
