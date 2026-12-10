/* ============================================================================
   Send an Anthropic request again when it was refused for load.

   429 (rate limit: the workspace's tokens or requests per minute), 529
   (overloaded) and 503 are answered before the model does any work, so
   nothing is billed and the same request can be sent again. With several
   recruiters starting LinkedIn searches in the same minute (each one reads
   about 100k input tokens), the per-minute limit is the first thing a team
   hits; a short wait then goes through instead of failing the run.

   Honours the retry-after header, adds up to a second of jitter so the
   team's retries do not come back together, and stops at the attempt or
   total-wait budget (or when the caller's signal aborts) with the last
   answer, which the caller handles as before. A stream that breaks after
   a 200 is never retried here (part of it may be billed).
   ========================================================================== */

export const RETRYABLE_ANTHROPIC_STATUSES: ReadonlySet<number> = new Set([429, 503, 529]);

export interface AnthropicRetryOptions {
  /** Total tries, the first included (default 4). */
  attempts?: number;
  /** Longest single wait (default 20 s). */
  maxWaitMs?: number;
  /** All waits together (default 40 s). */
  totalWaitMs?: number;
  signal?: AbortSignal;
  /** Test seams. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  onRetry?: (info: { status: number; attempt: number; waitMs: number }) => void;
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}

export function sleepUnlessAborted(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError(signal));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal!));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Milliseconds to wait before try `attempt + 1` (attempt counts from 1). */
export function anthropicRetryDelayMs(
  response: Pick<Response, "headers">,
  attempt: number,
  maxWaitMs = 20_000,
  random: () => number = Math.random,
): number {
  const header = response.headers.get("retry-after")?.trim() ?? "";
  const seconds = /^\d+(\.\d+)?$/.test(header) ? Number(header) : Number.NaN;
  const base = Number.isFinite(seconds) ? seconds * 1000 : 1000 * 2 ** (attempt - 1);
  return Math.max(0, Math.min(maxWaitMs, Math.round(base + random() * 1000)));
}

export async function fetchAnthropicWithRetry(
  send: () => Promise<Response>,
  options: AnthropicRetryOptions = {},
): Promise<Response> {
  const attempts = Math.max(1, Math.floor(options.attempts ?? 4));
  const maxWaitMs = options.maxWaitMs ?? 20_000;
  const totalWaitMs = options.totalWaitMs ?? 40_000;
  const sleep = options.sleep ?? sleepUnlessAborted;
  const random = options.random ?? Math.random;
  let waited = 0;
  for (let attempt = 1; ; attempt++) {
    const response = await send();
    if (!RETRYABLE_ANTHROPIC_STATUSES.has(response.status) || attempt >= attempts) return response;
    const waitMs = anthropicRetryDelayMs(response, attempt, maxWaitMs, random);
    if (waited + waitMs > totalWaitMs || options.signal?.aborted) return response;
    await response.body?.cancel().catch(() => undefined);
    options.onRetry?.({ status: response.status, attempt, waitMs });
    await sleep(waitMs, options.signal);
    waited += waitMs;
  }
}
