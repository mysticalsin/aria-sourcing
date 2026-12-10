/**
 * Sliding-window rate limiter, shared by every app instance.
 *
 * `checkRateLimit` records each request in Postgres (`rate_limit_hit`,
 * migration 0016) in a production build that has the service-role key, so a
 * limit holds across replicas and restarts. The bucket sent to the database is
 * the SHA-256 of the key: no client address or user id is stored in clear.
 *
 * Elsewhere (next dev, tests, no Supabase), or when the database does not
 * answer within RATE_LIMIT_TIMEOUT_MS, it falls back to the in-memory log
 * below (`checkMemoryRateLimit`): still a limit, per process only, never an
 * open door. RATE_LIMIT_STORE=memory|postgres overrides the choice.
 *
 * Algorithm (both stores): a sliding-window log. Each key keeps the timestamps
 * of the requests inside the current window; a request is recorded when fewer
 * than `max` remain, refused otherwise. Exact, no fixed-window burst.
 */

export type RateLimitOptions = {
  /** Window length in milliseconds. */
  windowMs: number;
  /** Maximum number of requests allowed per key within the window. */
  max: number;
};

export type RateLimitResult = {
  /** True when the request is within the limit (and has been recorded). */
  ok: boolean;
  /** Seconds the caller should wait before retrying (0 when ok). */
  retryAfterSec: number;
  /** Requests still allowed in the current window after this call (0 when blocked). */
  remaining: number;
};

/** Per-key log of request timestamps (ms epoch) currently inside the window. */
type Bucket = number[];

type RateLimitStore = {
  buckets: Map<string, Bucket>;
  lastSweep: number;
};

// How often the opportunistic sweep runs, and how long an untouched bucket may
// linger before it is reclaimed. Timer-free so it is safe on Edge/serverless:
// cleanup is piggy-backed onto `checkRateLimit` calls instead of setInterval.
const SWEEP_INTERVAL_MS = 60_000;
const MAX_IDLE_MS = 3_600_000;

const globalRef = globalThis as typeof globalThis & {
  __msourcingRateLimit?: RateLimitStore;
};

const store: RateLimitStore =
  globalRef.__msourcingRateLimit ??
  (globalRef.__msourcingRateLimit = { buckets: new Map(), lastSweep: Date.now() });

/**
 * Everyone behind one office address (NAT, VPN, a corporate proxy) shares an
 * address-only bucket. Signed-in routes size that bucket for a team
 * (route limit x SHARED_ADDRESS_TEAM) and then hold each person to the
 * route's own limit after sign-in (checkUserRateLimit). Eight recruiters in
 * one office approving drafts in bulk must not block each other.
 */
export const SHARED_ADDRESS_TEAM = 10;

/** The route's own limit for one signed-in person (address kept in the key). */
export async function checkUserRateLimit(
  req: Request,
  scope: string,
  userId: string,
  opts: RateLimitOptions,
): Promise<RateLimitResult> {
  return checkRateLimit(rateLimitKey(req, `${scope}:user`, userId), opts);
}

/**
 * Build a stable rate-limit key from the request IP, a logical scope, and an
 * optional user id.
 *
 * IP resolution is spoof-resistant: `x-real-ip` only when TRUST_X_REAL_IP=true
 * (the proxy in front overwrites it with the true client IP), then the LAST hop of
 * `x-forwarded-for` (appended by the closest trusted proxy — the leftmost entry is
 * attacker-controlled and must never be trusted), then a constant so unidentifiable
 * callers share one bucket rather than minting unlimited buckets. `scope` isolates
 * limits per endpoint; `userId` (when known) ties the limit to the principal.
 */
export function rateLimitKey(req: Request, scope: string, userId?: string | null): string {
  // X-Real-IP is a plain request header: a client reaching the app directly, or
  // through a proxy that forwards it untouched, can put any value there and pick
  // its own bucket. Honour it only when the operator says the proxy in front
  // overwrites it (TRUST_X_REAL_IP=true, e.g. the TLS edge of docker/edge).
  const realIp = process.env.TRUST_X_REAL_IP === "true" ? req.headers.get("x-real-ip")?.trim() : undefined;
  const forwarded = req.headers.get("x-forwarded-for");
  const hops = forwarded ? forwarded.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const ip = realIp || clientHop(hops, trustedProxyHops()) || "unknown";
  return `${scope}:${ip}:${userId ?? "anon"}`;
}

/**
 * How many trusted proxies append to `x-forwarded-for` in front of the app
 * (TRUSTED_PROXY_HOPS, default 1: the gateway). Behind two (e.g. Azure Front
 * Door then Container Apps ingress) the client is the second entry from the
 * right; with the default every client would otherwise share the last
 * proxy's address and one bucket.
 */
function trustedProxyHops(): number {
  const n = Number(process.env.TRUSTED_PROXY_HOPS);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : 1;
}

/** The entry `hops` from the right; the leftmost entries are client-supplied. */
export function clientHop(entries: string[], hops: number): string {
  return entries.length >= hops ? entries[entries.length - hops]! : entries[0] ?? "";
}

/**
 * In-memory store: check (and record) a request against the sliding window for
 * `key`, in this process only.
 *
 * On an allowed request the current timestamp is appended and `remaining` is
 * decremented. On a blocked request nothing is recorded and `retryAfterSec`
 * reflects when the oldest in-window hit expires.
 */
export function checkMemoryRateLimit(key: string, opts: RateLimitOptions): RateLimitResult {
  const now = Date.now();
  const windowMs = Math.max(1, opts.windowMs);
  const max = Math.max(0, Math.floor(opts.max));

  maybeSweep(now);

  const windowStart = now - windowMs;
  const existing = store.buckets.get(key);
  // Keep only hits still inside the window.
  const hits = existing ? existing.filter((t) => t > windowStart) : [];

  if (hits.length >= max) {
    // Blocked: do not record. Retry once the oldest in-window hit ages out.
    const oldest = hits[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    // Persist the pruned list so memory does not grow while blocked.
    store.buckets.set(key, hits);
    return { ok: false, retryAfterSec, remaining: 0 };
  }

  hits.push(now);
  store.buckets.set(key, hits);
  return { ok: true, retryAfterSec: 0, remaining: Math.max(0, max - hits.length) };
}

const RATE_LIMIT_TIMEOUT_MS = 2_000;

export type SharedRateLimitStore = {
  /** Supabase origin reachable from the server (the gateway). */
  url: string;
  serviceKey: string;
  fetchImpl?: typeof fetch;
};

/** The shared store to use, or null for the in-memory one. */
export function sharedRateLimitStore(env: Record<string, string | undefined> = process.env): SharedRateLimitStore | null {
  const mode = env.RATE_LIMIT_STORE;
  if (mode === "memory") return null;
  if (mode !== "postgres" && env.NODE_ENV !== "production") return null;
  const url = (env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/+$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  return url && serviceKey ? { url, serviceKey } : null;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

let lastFallbackLog = 0;
function logFallback(reason: string): void {
  const now = Date.now();
  if (now - lastFallbackLog < 60_000) return;
  lastFallbackLog = now;
  console.error(JSON.stringify({ event: "rate_limit_shared_store_unavailable", reason }));
}

/** Record a request in the shared Postgres store. Throws when it cannot answer. */
export async function checkSharedRateLimit(key: string, opts: RateLimitOptions, store: SharedRateLimitStore): Promise<RateLimitResult> {
  const windowMs = Math.min(86_400_000, Math.max(1_000, Math.floor(opts.windowMs)));
  const max = Math.floor(opts.max);
  if (max < 1) return { ok: false, retryAfterSec: Math.ceil(windowMs / 1000), remaining: 0 };
  const res = await (store.fetchImpl ?? fetch)(`${store.url}/rest/v1/rpc/rate_limit_hit`, {
    method: "POST",
    headers: {
      apikey: store.serviceKey,
      Authorization: `Bearer ${store.serviceKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ p_bucket: await sha256Hex(key), p_window_ms: windowMs, p_max: Math.min(max, 10_000) }),
    redirect: "error",
    signal: AbortSignal.timeout(RATE_LIMIT_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`rate_limit_hit answered ${res.status}`);
  const body = (await res.json()) as { ok?: unknown; remaining?: unknown; retry_after_sec?: unknown };
  if (typeof body.ok !== "boolean") throw new Error("rate_limit_hit answered an unexpected shape");
  return {
    ok: body.ok,
    remaining: typeof body.remaining === "number" ? body.remaining : 0,
    retryAfterSec: typeof body.retry_after_sec === "number" ? body.retry_after_sec : 0,
  };
}

/**
 * Check (and record) a request against the sliding window for `key`, across
 * every app instance when the shared store is available (see the file header).
 */
export async function checkRateLimit(key: string, opts: RateLimitOptions): Promise<RateLimitResult> {
  const store = sharedRateLimitStore();
  if (store) {
    try {
      return await checkSharedRateLimit(key, opts, store);
    } catch (error) {
      logFallback(error instanceof Error ? error.name : "error");
    }
  }
  return checkMemoryRateLimit(key, opts);
}

/**
 * Standard 429 response for a rate-limited request: JSON body
 * `{ ok: false, error: "rate_limited" }` plus a `Retry-After` header (seconds).
 */
export function tooManyRequests(retryAfterSec: number): Response {
  const retry = Math.max(1, Math.ceil(retryAfterSec));
  return new Response(JSON.stringify({ ok: false, error: "rate_limited" }), {
    status: 429,
    headers: {
      "Content-Type": "application/json",
      "Retry-After": String(retry),
    },
  });
}

/**
 * Opportunistic, timer-free cleanup. Throttled to once per `SWEEP_INTERVAL_MS`,
 * it drops buckets whose most recent hit is older than `MAX_IDLE_MS`, bounding
 * memory against one-off IPs that are never seen again.
 */
function maybeSweep(now: number): void {
  if (now - store.lastSweep < SWEEP_INTERVAL_MS) return;
  store.lastSweep = now;
  const cutoff = now - MAX_IDLE_MS;
  for (const [key, hits] of store.buckets) {
    const last = hits[hits.length - 1];
    if (last === undefined || last <= cutoff) store.buckets.delete(key);
  }
}
