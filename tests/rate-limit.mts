/* ============================================================================
   tests/rate-limit.mts
   Area: in-memory sliding-window rate limiter (src/lib/rate-limit.ts).

   Guards the provider-touching / auth endpoints (audit Gate 9). Verifies the
   limiter allows up to `max`, then blocks (429-shaped) within the window, then
   resets once the window elapses. The module reads the global `Date.now`, so we
   install a deterministic fake clock — no real sleeps, no flakiness.
   ========================================================================== */

import { checkMemoryRateLimit, checkRateLimit, checkSharedRateLimit, checkUserRateLimit, clientHop, sharedRateLimitStore, rateLimitKey, SHARED_ADDRESS_TEAM, tooManyRequests } from "../src/lib/rate-limit";
import { readFileSync } from "node:fs";

let pass = 0,
  fail = 0;
function ok(name: string, cond: boolean) {
  if (cond) pass++;
  else {
    fail++;
    console.log("FAIL:", name);
  }
}

/* ---- Deterministic clock (the limiter calls the global Date.now). ---- */
const realNow = Date.now;
let clock = 1_700_000_000_000;
Date.now = () => clock;

try {
  const key = "rl-test:203.0.113.7:user-1";
  const opts = { windowMs: 1000, max: 3 };

  /* Up to `max` requests are allowed, with decreasing `remaining`. */
  const r1 = checkMemoryRateLimit(key, opts);
  const r2 = checkMemoryRateLimit(key, opts);
  const r3 = checkMemoryRateLimit(key, opts);
  ok("1st request allowed (remaining 2)", r1.ok && r1.remaining === 2 && r1.retryAfterSec === 0);
  ok("2nd request allowed (remaining 1)", r2.ok && r2.remaining === 1);
  ok("3rd request allowed (remaining 0 — last in window)", r3.ok && r3.remaining === 0);

  /* The (max+1)-th request is blocked (the 429 case) — not recorded. */
  const r4 = checkMemoryRateLimit(key, opts);
  ok("4th request blocked (over max)", r4.ok === false && r4.remaining === 0);
  ok("blocked result carries a positive Retry-After", r4.retryAfterSec >= 1);

  /* Still blocked while the window has not fully elapsed. */
  clock += 500;
  const r5 = checkMemoryRateLimit(key, opts);
  ok("still blocked partway through the window", r5.ok === false);

  /* Once the window fully elapses past the first hit, the limit resets. */
  clock += 600; // 1100ms total since the first hit > windowMs (1000ms)
  const r6 = checkMemoryRateLimit(key, opts);
  ok("allowed again after the window resets", r6.ok === true && r6.remaining === 2);

  /* Buckets are isolated per key — one client cannot exhaust another's. */
  const rOther = checkMemoryRateLimit("rl-test:198.51.100.9:user-2", opts);
  ok("a different key has its own independent bucket", rOther.ok === true && rOther.remaining === 2);

  /* max:0 blocks everything immediately (degenerate config is fail-closed). */
  const rZero = checkMemoryRateLimit("rl-test:zero", { windowMs: 1000, max: 0 });
  ok("max:0 blocks the very first request", rZero.ok === false);

  /* tooManyRequests builds a correct 429 response. */
  const resp = tooManyRequests(7);
  ok("tooManyRequests => HTTP 429", resp.status === 429);
  ok("tooManyRequests sets Retry-After (seconds)", resp.headers.get("Retry-After") === "7");
  ok("tooManyRequests Retry-After is at least 1", tooManyRequests(0).headers.get("Retry-After") === "1");

  /* rateLimitKey derivation: scope + spoof-resistant client IP + user id.
     The LEFTMOST x-forwarded-for hop is attacker-controlled on append-style
     proxies (Vercel/CDNs), so we trust the LAST hop (closest trusted proxy). */
  const fwd = new Request("http://localhost/api/x", {
    headers: { "x-forwarded-for": "9.9.9.9, 10.0.0.1" },
  });
  ok("key uses the LAST x-forwarded-for hop (not the spoofable first) + scope + user", rateLimitKey(fwd, "scope", "u1") === "scope:10.0.0.1:u1");

  /* x-real-ip is a client-settable header: ignored unless the operator says the
     proxy in front overwrites it (TRUST_X_REAL_IP=true). */
  const bothIp = new Request("http://localhost/api/x", {
    headers: { "x-real-ip": "5.5.5.5", "x-forwarded-for": "9.9.9.9, 10.0.0.1" },
  });
  const realIp = new Request("http://localhost/api/x", { headers: { "x-real-ip": "5.5.5.5" } });
  const previousTrust = process.env.TRUST_X_REAL_IP;
  delete process.env.TRUST_X_REAL_IP;
  ok("by default a client's own x-real-ip is ignored (no bucket of its choosing)", rateLimitKey(bothIp, "scope", "u1") === "scope:10.0.0.1:u1");
  ok("by default x-real-ip alone gives the shared 'unknown' bucket", rateLimitKey(realIp, "scope") === "scope:unknown:anon");
  process.env.TRUST_X_REAL_IP = "true";
  ok("TRUST_X_REAL_IP=true prefers x-real-ip over x-forwarded-for", rateLimitKey(bothIp, "scope", "u1") === "scope:5.5.5.5:u1");
  ok("TRUST_X_REAL_IP=true falls back to x-real-ip and 'anon' when user is absent", rateLimitKey(realIp, "scope") === "scope:5.5.5.5:anon");
  if (previousTrust === undefined) delete process.env.TRUST_X_REAL_IP; else process.env.TRUST_X_REAL_IP = previousTrust;

  const noIp = new Request("http://localhost/api/x");
  ok("key falls back to 'unknown' IP so unidentified callers share one bucket", rateLimitKey(noIp, "scope") === "scope:unknown:anon");

  /* Behind two trusted proxies (CDN then platform ingress) the client is the
     second entry from the right; still never the leftmost, client-supplied one. */
  const threeHops = new Request("http://localhost/api/x", { headers: { "x-forwarded-for": "6.6.6.6, 7.7.7.7, 10.0.0.1" } });
  const previousHops = process.env.TRUSTED_PROXY_HOPS;
  process.env.TRUSTED_PROXY_HOPS = "2";
  ok("TRUSTED_PROXY_HOPS=2 keys on the second hop from the right", rateLimitKey(threeHops, "scope") === "scope:7.7.7.7:anon");
  process.env.TRUSTED_PROXY_HOPS = "junk";
  ok("an invalid TRUSTED_PROXY_HOPS keeps the last hop", rateLimitKey(threeHops, "scope") === "scope:10.0.0.1:anon");
  if (previousHops === undefined) delete process.env.TRUSTED_PROXY_HOPS; else process.env.TRUSTED_PROXY_HOPS = previousHops;
  ok("fewer entries than hops falls back to the first entry", clientHop(["1.1.1.1"], 2) === "1.1.1.1");
} finally {
  Date.now = realNow; // never leak the fake clock to other tests in the chain
}

/* Shared store (Postgres rate_limit_hit, migration 0016). */
{
  ok("no shared store outside a production build", sharedRateLimitStore({ NODE_ENV: "test", SUPABASE_URL: "http://gateway:8000", SUPABASE_SERVICE_ROLE_KEY: "k" }) === null);
  ok("no shared store without the service key", sharedRateLimitStore({ NODE_ENV: "production", SUPABASE_URL: "http://gateway:8000" }) === null);
  ok("RATE_LIMIT_STORE=memory turns it off", sharedRateLimitStore({ NODE_ENV: "production", RATE_LIMIT_STORE: "memory", SUPABASE_URL: "http://gateway:8000", SUPABASE_SERVICE_ROLE_KEY: "k" }) === null);
  const prodStore = sharedRateLimitStore({ NODE_ENV: "production", SUPABASE_URL: "http://gateway:8000/", SUPABASE_SERVICE_ROLE_KEY: "k" });
  ok("a production build with the service key uses the shared store", prodStore?.url === "http://gateway:8000" && prodStore.serviceKey === "k");

  const calls: { url: string; body: { p_bucket: string; p_window_ms: number; p_max: number }; auth: string | null }[] = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)), auth: new Headers(init?.headers).get("authorization") });
    return Response.json({ ok: false, remaining: 0, retry_after_sec: 42 });
  }) as typeof fetch;
  const shared = await checkSharedRateLimit("login:203.0.113.7:anon", { windowMs: 60_000, max: 5 }, { url: "http://gateway:8000", serviceKey: "svc", fetchImpl: fakeFetch });
  ok("the shared store answers the database's verdict", shared.ok === false && shared.retryAfterSec === 42 && shared.remaining === 0);
  ok("it calls the rate_limit_hit RPC with the service key", calls[0]?.url === "http://gateway:8000/rest/v1/rpc/rate_limit_hit" && calls[0]?.auth === "Bearer svc");
  ok("the bucket is a SHA-256 digest: no address or id in clear", /^[0-9a-f]{64}$/.test(calls[0]?.body.p_bucket ?? "") && !JSON.stringify(calls[0]?.body).includes("203.0.113.7"));
  ok("window and max are passed through", calls[0]?.body.p_window_ms === 60_000 && calls[0]?.body.p_max === 5);

  const failing = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
  let threw = false;
  try { await checkSharedRateLimit("k", { windowMs: 60_000, max: 5 }, { url: "http://gateway:8000", serviceKey: "svc", fetchImpl: failing }); } catch { threw = true; }
  ok("a store error is thrown to the caller (which falls back)", threw);

  // checkRateLimit falls back to memory when the shared store cannot answer.
  const saved = { ...process.env };
  const realFetch = globalThis.fetch;
  const realError = console.error;
  try {
    Object.assign(process.env, { RATE_LIMIT_STORE: "postgres", SUPABASE_URL: "http://gateway.invalid:8000", SUPABASE_SERVICE_ROLE_KEY: "svc" });
    globalThis.fetch = failing;
    console.error = () => undefined;
    const fallbackKey = `fallback:${crypto.randomUUID()}`;
    const first = await checkRateLimit(fallbackKey, { windowMs: 60_000, max: 1 });
    const second = await checkRateLimit(fallbackKey, { windowMs: 60_000, max: 1 });
    ok("with the database down the limit still holds (in memory), never open", first.ok && !second.ok);
  } finally {
    globalThis.fetch = realFetch;
    console.error = realError;
    for (const name of ["RATE_LIMIT_STORE", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) {
      if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name];
    }
  }
}

/* ---- One office address, eight people (POC, shift 484). ---- */
{
  const office = () => new Request("http://localhost/api/outreach/approve", { headers: { "x-forwarded-for": "198.51.100.20" } });
  const scope = `approve-${crypto.randomUUID()}`;
  let addressBlocked = 0;
  let personBlocked = 0;
  // Eight recruiters behind one NAT each approve 30 selected drafts in the same minute.
  for (let person = 0; person < 8; person++) {
    for (let i = 0; i < 30; i++) {
      const byAddress = await checkRateLimit(rateLimitKey(office(), scope), { windowMs: 60_000, max: 60 * SHARED_ADDRESS_TEAM });
      if (!byAddress.ok) { addressBlocked++; continue; }
      const byPerson = await checkUserRateLimit(office(), scope, `user-${person}`, { windowMs: 60_000, max: 60 });
      if (!byPerson.ok) personBlocked++;
    }
  }
  ok("an office of 8 approving 30 drafts each is never blocked", addressBlocked === 0 && personBlocked === 0);
  // One person past the route's own limit is held, the others are not.
  for (let i = 0; i < 40; i++) await checkUserRateLimit(office(), scope, "user-0", { windowMs: 60_000, max: 60 });
  const heldOne = await checkUserRateLimit(office(), scope, "user-0", { windowMs: 60_000, max: 60 });
  const freeOther = await checkUserRateLimit(office(), scope, "user-1", { windowMs: 60_000, max: 60 });
  ok("one person past the route limit is held; a teammate is not", !heldOne.ok && freeOther.ok);
}
for (const route of ["outreach/approve", "outreach/revoke", "outreach/send", "compliance/suppress", "source"]) {
  const source = readFileSync(new URL(`../src/app/api/${route}/route.ts`, import.meta.url), "utf8");
  ok(`${route}: address bucket sized for a team, per-person limit after sign-in`,
    source.includes("SHARED_ADDRESS_TEAM") && source.includes("checkUserRateLimit(req,"));
}

console.log(`RESULT rate-limit: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
