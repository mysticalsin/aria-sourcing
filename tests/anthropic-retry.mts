import {
  anthropicRetryDelayMs,
  fetchAnthropicWithRetry,
  RETRYABLE_ANTHROPIC_STATUSES,
} from "../src/lib/ai/anthropic-retry.ts";
import { readFileSync } from "node:fs";

/* Eight recruiters starting searches together hit Anthropic's per-minute
 * limits: refusals for load (not billed) are sent again (shift 484). */

let pass = 0;
let fail = 0;
function ok(name: string, condition: boolean) {
  if (condition) pass++;
  else {
    fail++;
    console.log("FAIL:", name);
  }
}

const reply = (status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ type: status === 200 ? "message" : "error" }), { status, headers });
const noSleep = async () => undefined;
const noJitter = () => 0;

{
  const statuses = [529, 429, 200];
  let calls = 0;
  const waits: number[] = [];
  const res = await fetchAnthropicWithRetry(async () => reply(statuses[calls++]!), {
    sleep: async (ms) => { waits.push(ms); },
    random: noJitter,
  });
  ok("overloaded then rate-limited then ok: ends ok", res.status === 200);
  ok("three sends", calls === 3);
  ok("exponential waits 1 s then 2 s", waits.join(",") === "1000,2000");
}

{
  let calls = 0;
  const res = await fetchAnthropicWithRetry(async () => { calls++; return reply(400); }, { sleep: noSleep });
  ok("a 400 (refused request) is never resent", res.status === 400 && calls === 1);
}

{
  let calls = 0;
  const res = await fetchAnthropicWithRetry(async () => { calls++; return reply(500); }, { sleep: noSleep });
  ok("a 500 is not resent (the model may have worked)", res.status === 500 && calls === 1);
}

{
  let calls = 0;
  const res = await fetchAnthropicWithRetry(async () => { calls++; return reply(529); }, { sleep: noSleep, random: noJitter });
  ok("gives up after 4 tries with the last answer", res.status === 529 && calls === 4);
  ok("the last answer's body is still readable", (await res.json() as { type?: string }).type === "error");
}

{
  let calls = 0;
  const waits: number[] = [];
  await fetchAnthropicWithRetry(async () => { calls++; return reply(429, { "retry-after": "30" }); }, {
    sleep: async (ms) => { waits.push(ms); },
    random: noJitter,
    maxWaitMs: 20_000,
    totalWaitMs: 40_000,
  });
  ok("retry-after is honoured up to the single-wait cap", waits[0] === 20_000);
  ok("stops when the total wait budget would be exceeded", calls === 3 && waits.length === 2);
}

{
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const res = await fetchAnthropicWithRetry(async () => { calls++; return reply(529); }, { signal: controller.signal, sleep: noSleep });
  ok("an aborted caller is not kept waiting", res.status === 529 && calls === 1);
}

ok("retry-after in seconds", anthropicRetryDelayMs(reply(429, { "retry-after": "3" }), 1, 20_000, noJitter) === 3000);
ok("jitter adds at most a second", anthropicRetryDelayMs(reply(529), 1, 20_000, () => 0.999) <= 2000);
ok("only load refusals are retryable", [429, 503, 529].every((s) => RETRYABLE_ANTHROPIC_STATUSES.has(s)) &&
  ![400, 401, 403, 404, 413, 500].some((s) => RETRYABLE_ANTHROPIC_STATUSES.has(s)));

// Every Anthropic request site goes through the retry (grep, like ai-user-quota).
for (const file of [
  "src/lib/sourcing/claude-web-search.ts",
  "src/lib/ai/tool-loop.ts",
  "src/app/api/ai/chat/route.ts",
  "src/lib/agents/server/draft.ts",
]) {
  const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  ok(`${file} retries Anthropic load refusals`, source.includes("fetchAnthropicWithRetry("));
}

console.log(`RESULT anthropic-retry: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
