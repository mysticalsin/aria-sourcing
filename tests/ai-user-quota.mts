/* Per-user AI quota and spend (src/lib/ai/spend.ts): the workspace caps come
 * first, then the user's monthly quota read from the database at each call;
 * an unreadable quota blocks the call; every call made for a user leaves one
 * row with its cost and tokens, never its content. */
import assert from "node:assert/strict";
import { test } from "node:test";

process.env.AI_USAGE_PERSIST = "off";
const { aiSpendGate, isAiActor, monthStartUtc, quotaVerdict, recordAiSpend, usageEventRow } = await import("../src/lib/ai/spend");
const { resetAiUsageForTests } = await import("../src/lib/ai/usage");

const actor = { userId: crypto.randomUUID(), workspaceId: crypto.randomUUID() };
const now = new Date("2026-12-08T15:30:00Z");

function service(answer: { data?: unknown; error?: { message: string } | null }, seen: unknown[] = []) {
  return () => ({
    rpc: async (name: string, args: unknown) => {
      seen.push({ name, args });
      return { data: answer.data ?? null, error: answer.error ?? null };
    },
    from: (table: string) => ({
      insert: async (row: unknown) => {
        seen.push({ table, row });
        return { error: answer.error ?? null };
      },
    }),
  }) as never;
}

const quiet = <T,>(run: () => Promise<T>) => {
  const [info, error] = [console.info, console.error];
  console.info = () => {};
  console.error = () => {};
  return run().finally(() => {
    console.info = info;
    console.error = error;
  });
};

test("the quota rule", () => {
  assert.deepEqual(quotaVerdict(3, null), { ok: true });
  assert.deepEqual(quotaVerdict(9.99, 10), { ok: true });
  assert.equal(quotaVerdict(10, 10).ok, false);
  assert.match(quotaVerdict(10, 10).reason ?? "", /\$10\.00.*Ask an admin/);
  assert.match(quotaVerdict(0, 0).reason ?? "", /\$0/);
  assert.equal(monthStartUtc(now), "2026-12-01T00:00:00.000Z");
  assert.equal(isAiActor(actor), true);
  assert.equal(isAiActor({ userId: "user-1", workspaceId: actor.workspaceId }), false);
});

test("no actor: only the workspace caps, no database read", async () => {
  resetAiUsageForTests();
  const seen: unknown[] = [];
  const status = await aiSpendGate(null, now, service({ data: { spent_usd: 99, quota_usd: 1 } }, seen));
  assert.equal(status.ok, true);
  assert.equal(seen.length, 0);
});

test("the user's quota is read at each call, for this UTC month", async () => {
  resetAiUsageForTests();
  const seen: { name?: string; args?: Record<string, unknown> }[] = [];
  const under = await aiSpendGate(actor, now, service({ data: { spent_usd: "4.20", quota_usd: "10.00" } }, seen));
  assert.equal(under.ok, true);
  assert.equal(under.userMonthUsd, 4.2);
  assert.equal(under.userQuotaUsd, 10);
  assert.deepEqual(seen[0], { name: "ai_user_spend", args: { p_user_id: actor.userId, p_since: "2026-12-01T00:00:00.000Z" } });

  const over = await aiSpendGate(actor, now, service({ data: { spent_usd: 10.01, quota_usd: 10 } }));
  assert.equal(over.ok, false);
  assert.match(over.reason ?? "", /quota/);

  const unlimited = await aiSpendGate(actor, now, service({ data: { spent_usd: 500, quota_usd: null } }));
  assert.equal(unlimited.ok, true);
  assert.equal(unlimited.userQuotaUsd, null);
});

test("an unreadable quota blocks the call; a missing service client skips per-user tracking", async () => {
  resetAiUsageForTests();
  const broken = await quiet(() => aiSpendGate(actor, now, service({ error: { message: "function ai_user_spend does not exist" } })));
  assert.equal(broken.ok, false);
  assert.match(broken.reason ?? "", /could not be checked/);
  const noService = await aiSpendGate(actor, now, () => null);
  assert.equal(noService.ok, true);
});

test("the workspace caps still come first", async () => {
  resetAiUsageForTests();
  const saved = process.env.AI_DAILY_BUDGET_USD;
  process.env.AI_DAILY_BUDGET_USD = "0";
  try {
    const seen: unknown[] = [];
    const status = await aiSpendGate(actor, now, service({ data: { spent_usd: 0, quota_usd: null } }, seen));
    assert.equal(status.ok, false);
    assert.match(status.reason ?? "", /Daily AI budget/);
    assert.equal(seen.length, 0);
  } finally {
    if (saved === undefined) delete process.env.AI_DAILY_BUDGET_USD;
    else process.env.AI_DAILY_BUDGET_USD = saved;
  }
});

test("a call made for a user leaves one row with cost and tokens, never content", async () => {
  resetAiUsageForTests();
  const seen: { table?: string; row?: Record<string, unknown> }[] = [];
  const usage = { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 50, server_tool_use: { web_search_requests: 2 } };
  const cost = await quiet(() =>
    recordAiSpend({ task: "sourcing", activity: "web-sourcing", model: "claude-sonnet-5-5", usage, actor }, now, service({}, seen)),
  );
  assert.ok(cost > 0.02);
  assert.equal(seen.length, 1);
  assert.deepEqual(Object.keys(seen[0].row ?? {}).sort(), [
    "activity", "cache_read_tokens", "cost_usd", "input_tokens", "model", "output_tokens", "task", "user_id", "web_searches", "workspace_id",
  ]);
  assert.equal(seen[0].table, "ai_usage_events");
  assert.equal(seen[0].row?.user_id, actor.userId);
  assert.equal(seen[0].row?.web_searches, 2);

  const none: unknown[] = [];
  await quiet(() => recordAiSpend({ task: "chat", model: "claude-haiku-5-5", usage }, now, service({}, none)));
  assert.equal(none.length, 0, "no actor, no row");

  const failing = await quiet(() =>
    recordAiSpend({ task: "chat", model: "claude-haiku-5-5", usage, actor }, now, service({ error: { message: "down" } })),
  );
  assert.ok(failing > 0, "a failed row never fails the call");
});

test("event rows are sanitized to the table's checks", () => {
  const row = usageEventRow(actor, { task: "Weird Task!", model: "model with spaces", usage: { input_tokens: -5, output_tokens: 1.6 } }, Number.NaN);
  assert.equal(row.task, "other");
  assert.equal(row.activity, "untracked");
  assert.equal(row.model, "unknown");
  assert.equal(row.input_tokens, 0);
  assert.equal(row.output_tokens, 2);
  assert.equal(row.cost_usd, 0);
});

test("every Claude call site goes through the per-user gate and ledger", async () => {
  const { readFileSync } = await import("node:fs");
  for (const file of [
    "src/app/api/ai/chat/route.ts",
    "src/app/api/sourcing-agent/route.ts",
    "src/app/api/source/campaign/route.ts",
    "src/lib/ai/tool-loop.ts",
    "src/lib/sourcing/unified-providers.ts",
    "src/lib/agents/server/draft.ts",
    "src/lib/agents/server/deps.ts",
  ]) {
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(source, /\baiBudgetStatus\(|\brecordAiUsage\(/, `${file} bypasses the per-user quota`);
    assert.match(source, /aiSpendGate|recordAiSpend/, `${file} lost its AI gate`);
  }
});
