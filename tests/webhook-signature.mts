import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { signWebhook, verifySignedWebhook, WEBHOOK_TOLERANCE_SECONDS } from "../src/lib/webhook-signature";

const secret = "whsec-test-0123456789abcdef";
const now = 1_765_000_000;
const headersFor = (timestamp: number | string, signature: string) =>
  new Headers({ "x-aria-timestamp": String(timestamp), "x-aria-signature": signature });

test("a fresh, correctly signed request is accepted once, then refused as a replay", async () => {
  const rawBody = JSON.stringify({ providerId: crypto.randomUUID() });
  const signature = signWebhook(secret, now, rawBody);
  const input = { scope: "test", secret, rawBody, headers: headersFor(now, signature), nowSeconds: now };
  assert.deepEqual(await verifySignedWebhook(input), { ok: true });
  assert.deepEqual(await verifySignedWebhook(input), { ok: false, status: 409, reason: "Replayed request." });
});

test("a retry signed again with a new timestamp is a new request", async () => {
  const rawBody = JSON.stringify({ providerId: crypto.randomUUID() });
  const first = await verifySignedWebhook({ scope: "test", secret, rawBody, headers: headersFor(now, signWebhook(secret, now, rawBody)), nowSeconds: now });
  const retry = await verifySignedWebhook({ scope: "test", secret, rawBody, headers: headersFor(now + 30, signWebhook(secret, now + 30, rawBody)), nowSeconds: now + 30 });
  assert.ok(first.ok && retry.ok);
});

test("stale, tampered, unsigned or unconfigured requests are refused", async () => {
  const rawBody = JSON.stringify({ providerId: crypto.randomUUID() });
  const old = now - WEBHOOK_TOLERANCE_SECONDS - 1;
  assert.deepEqual(
    await verifySignedWebhook({ scope: "test", secret, rawBody, headers: headersFor(old, signWebhook(secret, old, rawBody)), nowSeconds: now }),
    { ok: false, status: 401, reason: "Stale signature." },
  );
  const future = now + WEBHOOK_TOLERANCE_SECONDS + 1;
  assert.equal((await verifySignedWebhook({ scope: "test", secret, rawBody, headers: headersFor(future, signWebhook(secret, future, rawBody)), nowSeconds: now })).ok, false);
  // The signature covers the timestamp: moving it breaks the signature.
  assert.equal((await verifySignedWebhook({ scope: "test", secret, rawBody, headers: headersFor(now, signWebhook(secret, now - 1000, rawBody)), nowSeconds: now })).ok, false);
  // Body-only HMAC (the former scheme) is refused.
  const bodyOnly = (await import("node:crypto")).createHmac("sha256", secret).update(rawBody).digest("hex");
  assert.equal((await verifySignedWebhook({ scope: "test", secret, rawBody, headers: headersFor(now, bodyOnly), nowSeconds: now })).ok, false);
  assert.equal((await verifySignedWebhook({ scope: "test", secret, rawBody: rawBody + " ", headers: headersFor(now, signWebhook(secret, now, rawBody)), nowSeconds: now })).ok, false);
  assert.equal((await verifySignedWebhook({ scope: "test", secret: "other-secret", rawBody, headers: headersFor(now, signWebhook(secret, now, rawBody)), nowSeconds: now })).ok, false);
  assert.equal((await verifySignedWebhook({ scope: "test", secret, rawBody, headers: new Headers(), nowSeconds: now })).ok, false);
  assert.equal((await verifySignedWebhook({ scope: "test", secret: "", rawBody, headers: headersFor(now, signWebhook("", now, rawBody)), nowSeconds: now })).ok, false);
});

test("both email webhooks use the timestamped scheme", () => {
  for (const route of ["src/app/api/webhooks/email-inbound/route.ts", "src/app/api/webhooks/email-delivery/route.ts"]) {
    const source = readFileSync(new URL(`../${route}`, import.meta.url), "utf8");
    assert.match(source, /await verifySignedWebhook\(\{ scope: "email-(inbound|delivery)", secret: SECRET\(\), rawBody, headers: req\.headers \}\)/, route);
    assert.ok(!source.includes("createHmac"), `${route} keeps no body-only HMAC`);
  }
});
