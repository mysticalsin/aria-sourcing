/* ============================================================================
   Claude spend per user (server-only): the per-user side of usage.ts.

   usage.ts keeps the workspace-wide ledger and caps (one Anthropic key for
   the whole server). This module adds who the call was for:
   - `aiSpendGate(actor)`: the workspace caps, then the user's own monthly
     quota (table user_ai_quotas, set by an admin on the Users page). Read
     from the database at every call, so a quota change applies at once.
   - `recordAiSpend({ ..., actor })`: the workspace ledger, then one row in
     ai_usage_events (cost and tokens, never content).

   No actor (demo mode, tests, a caller without a signed-in user): only the
   workspace caps apply, as before. No service client (no service-role key):
   per-user tracking is unavailable and skipped. A quota that cannot be read
   blocks the call (fail closed): a quota is a spending limit.

   Server code only (it uses the service client). No "server-only" import:
   tool-loop.ts imports this module and its Node tests load it unmocked.
   ========================================================================== */

import { getServiceSupabase } from "@/lib/supabase/server";
import { defaultActivityForTask, isAiActivity, type AiActivity } from "./activities";
import { aiBudgetStatus, recordAiUsage, type AiBudgetStatus, type AnthropicUsage } from "./usage";

/** The signed-in user a Claude call is made for, in their workspace. */
export interface AiActor {
  userId: string;
  workspaceId: string;
}

export interface AiSpendStatus extends AiBudgetStatus {
  /** This user's spend this UTC month (only when an actor was checked). */
  userMonthUsd?: number;
  /** Their monthly quota; null = no personal limit. */
  userQuotaUsd?: number | null;
}

type Service = NonNullable<ReturnType<typeof getServiceSupabase>>;
type ServiceSource = () => Service | null;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isAiActor(value: unknown): value is AiActor {
  if (!value || typeof value !== "object") return false;
  const actor = value as Record<string, unknown>;
  return typeof actor.userId === "string" && UUID.test(actor.userId) &&
    typeof actor.workspaceId === "string" && UUID.test(actor.workspaceId);
}

/** Start of the UTC month: the same month boundary as the workspace ledger. */
export function monthStartUtc(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

const money = (value: number) => `$${value.toFixed(2)}`;

/** The quota rule alone: spent at or over the quota = no more calls this month. */
export function quotaVerdict(spentUsd: number, quotaUsd: number | null): { ok: boolean; reason?: string } {
  if (quotaUsd === null) return { ok: true };
  if (spentUsd >= quotaUsd) {
    return {
      ok: false,
      reason: quotaUsd === 0
        ? "Your AI quota is $0 this month. Ask an admin of this workspace to raise it."
        : `Your monthly AI quota (${money(quotaUsd)}) is used up. Ask an admin of this workspace to raise it.`,
    };
  }
  return { ok: true };
}

const finiteOrNull = (value: unknown): number | null => {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
};

/** The workspace caps, then the user's monthly quota. */
export async function aiSpendGate(
  actor: AiActor | null | undefined,
  now = new Date(),
  service: ServiceSource = getServiceSupabase,
): Promise<AiSpendStatus> {
  const workspace = aiBudgetStatus(now);
  if (!workspace.ok || !actor) return workspace;
  const svc = service();
  if (!svc) return workspace;
  try {
    const { data, error } = await svc.rpc("ai_user_spend", { p_user_id: actor.userId, p_since: monthStartUtc(now) });
    if (error || !data || typeof data !== "object") throw new Error(error?.message ?? "no answer");
    const row = data as Record<string, unknown>;
    const spent = finiteOrNull(row.spent_usd) ?? 0;
    const quota = row.quota_usd === null || row.quota_usd === undefined ? null : finiteOrNull(row.quota_usd);
    const verdict = quotaVerdict(spent, quota);
    return { ...workspace, ...verdict, userMonthUsd: spent, userQuotaUsd: quota };
  } catch (cause) {
    console.error(JSON.stringify({ event: "ai_quota_check_failed", error: cause instanceof Error ? cause.message.slice(0, 160) : "unknown" }));
    return { ...workspace, ok: false, reason: "Your AI quota could not be checked, so no AI call was made. Try again shortly." };
  }
}

const SLUG = /^[a-z][a-z0-9_-]{0,39}$/;
const MODEL = /^[A-Za-z0-9._:/-]{1,160}$/;
const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.min(Math.round(value), 2_000_000_000) : 0;

/** The ai_usage_events row for one call (exported for tests). */
export function usageEventRow(
  actor: AiActor,
  entry: { task: string; model: string; usage: AnthropicUsage | null | undefined; activity?: AiActivity },
  costUsd: number,
) {
  const activity = isAiActivity(entry.activity) ? entry.activity : defaultActivityForTask(entry.task);
  return {
    workspace_id: actor.workspaceId,
    user_id: actor.userId,
    task: SLUG.test(entry.task) ? entry.task : "other",
    activity: SLUG.test(activity) ? activity : "untracked",
    model: MODEL.test(entry.model) ? entry.model : "unknown",
    input_tokens: count(entry.usage?.input_tokens),
    output_tokens: count(entry.usage?.output_tokens),
    cache_read_tokens: count(entry.usage?.cache_read_input_tokens),
    web_searches: count(entry.usage?.server_tool_use?.web_search_requests),
    cost_usd: Number.isFinite(costUsd) && costUsd > 0 ? Math.min(Number(costUsd.toFixed(6)), 9999) : 0,
  };
}

/** The workspace ledger, then the user's row. Returns the call's cost (USD).
 *  A failed row is logged, never thrown: the call already happened. */
export async function recordAiSpend(
  entry: { task: string; model: string; usage: AnthropicUsage | null | undefined; activity?: AiActivity; actor?: AiActor | null },
  now = new Date(),
  service: ServiceSource = getServiceSupabase,
): Promise<number> {
  const { actor, ...ledgerEntry } = entry;
  const cost = recordAiUsage(ledgerEntry, now);
  if (!actor) return cost;
  try {
    const svc = service();
    if (!svc) return cost;
    const { error } = await svc.from("ai_usage_events").insert(usageEventRow(actor, ledgerEntry, cost));
    if (error) throw new Error(error.message);
  } catch (cause) {
    console.error(JSON.stringify({ event: "ai_usage_event_failed", error: cause instanceof Error ? cause.message.slice(0, 160) : "unknown" }));
  }
  return cost;
}
