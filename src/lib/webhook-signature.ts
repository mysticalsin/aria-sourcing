import { createHmac, timingSafeEqual } from "node:crypto";
import { checkRateLimit } from "@/lib/rate-limit";

/**
 * ARIA's signed-webhook scheme (email-inbound, email-delivery).
 *
 * The provider adapter sends, on every attempt:
 *   X-Aria-Timestamp: <unix seconds when this attempt was signed>
 *   X-Aria-Signature: hex(HMAC-SHA256(secret, "<timestamp>.<raw body>"))
 *
 * A request is accepted once: the timestamp must be within five minutes of the
 * server clock, and the same signature is refused for ten minutes after it was
 * first seen (shared store, so across app instances). A retry of a delivery is
 * signed again with a new timestamp and is accepted; the routes' own
 * idempotency (provider ids) absorbs the duplicate. Without a secret
 * configured every request is refused.
 */

export const WEBHOOK_TOLERANCE_SECONDS = 300;
const REPLAY_WINDOW_MS = 2 * WEBHOOK_TOLERANCE_SECONDS * 1000;

export function signWebhook(secret: string, timestamp: number | string, rawBody: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest("hex");
}

export type WebhookVerdict =
  | { ok: true }
  | { ok: false; status: 401 | 409; reason: string };

export async function verifySignedWebhook(input: {
  scope: string;
  secret: string;
  rawBody: string;
  headers: Headers;
  nowSeconds?: number;
}): Promise<WebhookVerdict> {
  const refused = (reason: string): WebhookVerdict => ({ ok: false, status: 401, reason });
  if (!input.secret) return refused("Bad signature.");
  const timestamp = input.headers.get("x-aria-timestamp")?.trim() ?? "";
  const signature = input.headers.get("x-aria-signature")?.trim().toLowerCase() ?? "";
  if (!/^\d{1,12}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature)) return refused("Bad signature.");

  const expected = Buffer.from(signWebhook(input.secret, timestamp, input.rawBody), "utf8");
  const given = Buffer.from(signature, "utf8");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return refused("Bad signature.");

  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > WEBHOOK_TOLERANCE_SECONDS) return refused("Stale signature.");

  // First sighting of this exact signed request wins; a replay inside the
  // tolerance window is refused.
  const seen = await checkRateLimit(`webhook-replay:${input.scope}:${signature}`, { windowMs: REPLAY_WINDOW_MS, max: 1 });
  if (!seen.ok) return { ok: false, status: 409, reason: "Replayed request." };
  return { ok: true };
}
