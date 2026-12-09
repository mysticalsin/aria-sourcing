import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getServiceSupabase } from "@/lib/supabase/server";
import { readBoundedBody } from "@/lib/api/validate";
import { verifySignedWebhook } from "@/lib/webhook-signature";
import { safeLog } from "@/lib/log-redact";

export const dynamic = "force-dynamic";

/**
 * Email delivery webhook — the delivery half of the durable email outbox (Rock 2).
 *
 * A provider adapter (SES / SendGrid / Postmark / …) normalizes its native
 * delivery notifications into the signed shape below and POSTs them here. Each
 * event is recorded through the service-only `record_email_delivery_event` RPC:
 * an append-only receipt on email_delivery_events, and a permanent bounce or a
 * spam complaint upserts the workspace suppression list. Send state is never
 * mutated here.
 *
 * Auth is our own HMAC over the raw body (the adapter holds the shared secret),
 * timing-safe compared BEFORE any parsing. A missing service client returns 503
 * so the adapter retries rather than dropping the event.
 *
 * NOTE (owner-verify pending): shipped DEGRADED (Codex re-attack owed 2026-07-23)
 * and not exercised end-to-end in the build sandbox — the RPC + table it feeds are
 * DB-tested (tests/email-durability-db.sh); this thin adapter is not.
 */

const WEBHOOK_MAX_BODY_BYTES = 1_000_000;
const SECRET = () => process.env.EMAIL_DELIVERY_WEBHOOK_SECRET ?? "";
// Replay horizon: reject events OLDER than this. It MUST stay shorter than the
// dedup receipt retention floor (90 days) so a receipt always outlives any
// event the webhook will still process — a replay of an event older than the
// horizon is refused outright, so a garbage-collected receipt can never be
// re-processed. Providers deliver bounce/complaint events within hours/days;
// 60 days is generous while keeping the receipt-outlives-horizon invariant.
const EVENT_MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000;
// And reject events dated in the FUTURE beyond a small clock-skew allowance: a
// future-dated occurredAt would otherwise sidestep the age check (negative age)
// and could be replayed after its receipt is GC'd (Codex).
const EVENT_MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

const EventSchema = z.object({
  workspaceId: z.string().uuid(),
  rfcMessageId: z.string().min(3).max(998).regex(/^<[^<>@\s]+@[^<>@\s]+>$/),
  eventStatus: z.enum(["delivered", "bounced", "complained", "opened"]),
  occurredAt: z.string().datetime(),
  permanent: z.boolean().optional().default(false),
  errorCode: z.number().int().optional(),
});
const PayloadSchema = z.object({ events: z.array(EventSchema).min(1).max(500) });


export async function POST(req: NextRequest) {
  // Bound the unauthenticated body BEFORE buffering it (an attacker without the
  // secret can still stream a large body ahead of the signature check).
  let rawBody: string;
  try {
    rawBody = await readBoundedBody(req, WEBHOOK_MAX_BODY_BYTES);
  } catch {
    return NextResponse.json({ ok: false, reason: "Body too large." }, { status: 413 });
  }

  // Timestamped HMAC, refused when stale or replayed (src/lib/webhook-signature.ts).
  const verdict = await verifySignedWebhook({ scope: "email-delivery", secret: SECRET(), rawBody, headers: req.headers });
  if (!verdict.ok) {
    return NextResponse.json({ ok: false, reason: verdict.reason }, { status: verdict.status });
  }

  const supabase = getServiceSupabase();
  if (!supabase) {
    safeLog("email delivery webhook: service client unavailable", { hasSupabase: false });
    return NextResponse.json({ ok: false, reason: "Service client unavailable." }, { status: 503 });
  }

  let parsed: z.infer<typeof PayloadSchema>;
  try {
    parsed = PayloadSchema.parse(JSON.parse(rawBody));
  } catch {
    return NextResponse.json({ ok: false, reason: "Invalid payload." }, { status: 400 });
  }

  let recorded = 0;
  let failed = 0;
  let skippedStale = 0;
  const now = Date.now();
  for (const event of parsed.events) {
    // Refuse events outside the processing window: older than the replay horizon
    // (receipt may be GC'd) OR dated in the future beyond clock skew (a future
    // date would otherwise dodge the age check and be replayable after GC).
    const ageMs = now - Date.parse(event.occurredAt);
    if (ageMs > EVENT_MAX_AGE_MS || ageMs < -EVENT_MAX_FUTURE_SKEW_MS) {
      skippedStale += 1;
      continue;
    }
    const { data, error } = await supabase.rpc("record_email_delivery_event", {
      p_workspace_id: event.workspaceId,
      p_rfc_message_id: event.rfcMessageId,
      p_event_status: event.eventStatus,
      p_provider_occurred_at: event.occurredAt,
      p_provider_error_code: event.errorCode ?? null,
      p_permanent: event.permanent,
    });
    const result = data as { recorded?: boolean } | null;
    if (error || result?.recorded !== true) {
      failed++;
      safeLog("email delivery webhook: record failed", { message: error?.message, code: error?.code });
    } else {
      recorded++;
    }
  }

  // Any failure returns 503 so the adapter retries the batch; the RPC is
  // idempotent, so a redelivered event is a no-op.
  if (failed > 0) {
    return NextResponse.json({ ok: false, recorded, failed, skippedStale }, { status: 503 });
  }
  return NextResponse.json({ ok: true, recorded, skippedStale });
}
