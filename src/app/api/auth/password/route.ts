import type { NextRequest } from "next/server";
import { z } from "zod";
import { validateBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitKey, tooManyRequests } from "@/lib/rate-limit";
import { json, refuseCrossSiteMutation, sessionClient } from "@/lib/supabase/session-route";

/**
 * Email + password sign-in, done by the server: GoTrue's session goes into
 * httpOnly cookies (SUPABASE_COOKIE_OPTIONS) and never reaches page scripts.
 * Used by the sign-in page, the invitation page (after the password is set)
 * and My account (after a password change ends every session).
 *
 * Throttled per client address and per account, in the shared store.
 * Answers a code, never GoTrue's text.
 */

export const dynamic = "force-dynamic";

const SignInSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  password: z.string().min(1).max(256),
});

export async function POST(req: NextRequest) {
  const refused = refuseCrossSiteMutation(req);
  if (refused) return refused;

  // An office signs in from one address (8 people at 9:00, typos included);
  // guessing is held per account below (10 tries in 15 minutes).
  const byAddress = await checkRateLimit(rateLimitKey(req, "auth-password"), { windowMs: 60_000, max: 30 });
  if (!byAddress.ok) return tooManyRequests(byAddress.retryAfterSec);

  const validated = await validateBody(req, SignInSchema, { maxBytes: 2_000 });
  if (!validated.ok) return validated.response;
  const { email, password } = validated.data;

  const byAccount = await checkRateLimit(`auth-password-account:${email}`, { windowMs: 15 * 60_000, max: 10 });
  if (!byAccount.ok) return tooManyRequests(byAccount.retryAfterSec);

  const client = await sessionClient();
  if (!client) return json({ ok: false, error: "unavailable" }, 503);
  try {
    const { error } = await client.auth.signInWithPassword({ email, password });
    if (!error) return json({ ok: true });
    if (/email not confirmed/i.test(error.message)) return json({ ok: false, error: "not_confirmed" }, 401);
    if ((error.status ?? 400) >= 500) return json({ ok: false, error: "unavailable" }, 503);
    return json({ ok: false, error: "invalid_credentials" }, 401);
  } catch {
    return json({ ok: false, error: "unavailable" }, 503);
  }
}
