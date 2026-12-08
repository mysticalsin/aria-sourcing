import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { validateBody } from "@/lib/api/validate";
import { JOB_TITLE_MAX, NAME_MAX } from "@/lib/account/model";
import { AccountError, readAccount, requireAccount, updateProfile } from "@/lib/account/server";

/* My account: the signed-in person's profile and this month's usage (GET),
 * their name and job title (PATCH). Owner 2026-12-08. */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({
  name: z.string().max(NAME_MAX + 20),
  jobTitle: z.string().max(JOB_TITLE_MAX + 20),
}).strict();

const json = (body: Record<string, unknown>, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

function failure(err: unknown) {
  if (err instanceof AccountError) return json({ ok: false, error: err.message }, err.status);
  console.error(JSON.stringify({ event: "account_failed", error: err instanceof Error ? err.name : "unknown" }));
  return json({ ok: false, error: "Your account is unavailable right now." }, 503);
}

export async function GET(req: NextRequest) {
  const auth = await requireAccount(req);
  if (!auth.ok) return auth.response;
  try {
    return json({ ok: true, account: await readAccount(auth.ctx) });
  } catch (err) {
    return failure(err);
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireAccount(req, { mutation: true });
  if (!auth.ok) return auth.response;
  const parsed = await validateBody(req, Body, { maxBytes: 1_000 });
  if (!parsed.ok) return parsed.response;
  try {
    await updateProfile(auth.ctx, parsed.data);
    return json({ ok: true, account: await readAccount(auth.ctx) });
  } catch (err) {
    return failure(err);
  }
}
