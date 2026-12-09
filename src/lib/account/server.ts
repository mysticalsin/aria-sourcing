/* ============================================================================
   My account, server side (owner 2026-12-08). The signed-in person reads and
   changes their own profile only: name, job title, photo, password. Every
   write goes through the service client after the session check here; the
   photo is served to teammates of the same workspace only.
   ========================================================================== */

import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { isSameOriginRequest } from "@/lib/api/same-origin-json";
import { monthStartUtc } from "@/lib/ai/spend";
import { checkRateLimit, rateLimitKey } from "@/lib/rate-limit";
import { prodFailClosed, supabaseEnabled } from "@/lib/supabase/config";
import { getServerSupabase, getServiceSupabase } from "@/lib/supabase/server";
import type { Role } from "@/lib/types";
import { EMPTY_ACTIVITY, passwordProblem, type UserActivity } from "@/lib/users/model";
import { verifyCurrentPassword } from "./verify-password";
import {
  JOB_TITLE_MAX,
  NAME_MAX,
  PHOTO_MAX_BYTES,
  cleanText,
  sniffImage,
  type AccountReport,
  type PhotoType,
} from "./model";

type Svc = NonNullable<ReturnType<typeof getServiceSupabase>>;

export interface AccountContext {
  svc: Svc;
  userId: string;
  email: string;
  workspaceId: string;
}

export class AccountError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const json = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** Any signed-in person (viewers included): it is their own account. */
export async function requireAccount(
  req: NextRequest,
  options: { mutation?: boolean; scope?: string; perMinute?: number } = {},
): Promise<{ ok: true; ctx: AccountContext } | { ok: false; response: Response }> {
  const prodBlock = prodFailClosed();
  if (prodBlock) return { ok: false, response: prodBlock };
  if (!supabaseEnabled) {
    return { ok: false, response: json(503, { ok: false, error: "Accounts need the Supabase backend (docker compose up)." }) };
  }
  if (options.mutation && !isSameOriginRequest(req)) {
    return { ok: false, response: json(403, { ok: false, error: "Cross-origin request refused." }) };
  }
  const session = await getServerSupabase();
  if (!session) return { ok: false, response: json(503, { ok: false, error: "Authentication unavailable." }) };
  const { data: { user } } = await session.auth.getUser();
  if (!user) return { ok: false, response: json(401, { ok: false, error: "Not authenticated." }) };
  const rl = await checkRateLimit(rateLimitKey(req, options.scope ?? "account", user.id), { windowMs: 60_000, max: options.perMinute ?? 60 });
  if (!rl.ok) return { ok: false, response: json(429, { ok: false, error: "Too many requests. Try again in a minute." }) };
  const { data: workspaceId, error } = await session.rpc("current_workspace_id");
  if (error || typeof workspaceId !== "string" || !workspaceId) {
    return { ok: false, response: json(400, { ok: false, error: "Workspace not found." }) };
  }
  const svc = getServiceSupabase();
  if (!svc) return { ok: false, response: json(503, { ok: false, error: "Service client unavailable." }) };
  return { ok: true, ctx: { svc, userId: user.id, email: user.email ?? "", workspaceId } };
}

const num = (value: unknown) => {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0;
};

const asRole = (value: unknown): Role => (value === "admin" || value === "member" || value === "viewer" ? value : "viewer");

function activityFrom(row: Record<string, unknown> | undefined): UserActivity {
  if (!row) return { ...EMPTY_ACTIVITY };
  return {
    aiUsd: num(row.ai_usd),
    aiCalls: num(row.ai_calls),
    sourcingRuns: num(row.sourcing_runs),
    candidatesFound: num(row.candidates_found),
    candidatesAdded: num(row.candidates_added),
    profilesRead: num(row.profiles_read),
    invitationsSent: num(row.invitations_sent),
    messagesSent: num(row.messages_sent),
  };
}

export async function readAccount(ctx: AccountContext, now = new Date()): Promise<AccountReport> {
  const { svc, userId, workspaceId } = ctx;
  const since = monthStartUtc(now);
  const [profile, workspace, account, spend, activity, bridge] = await Promise.all([
    svc.from("profiles").select("full_name, email, role, created_at, job_title, photo_updated_at").eq("id", userId).maybeSingle(),
    svc.from("workspaces").select("name").eq("id", workspaceId).maybeSingle(),
    svc.auth.admin.getUserById(userId),
    svc.rpc("ai_user_spend", { p_user_id: userId, p_since: since }),
    svc.rpc("workspace_user_activity", { p_workspace_id: workspaceId, p_since: since }),
    svc.from("linkedin_bridge_accounts").select("user_id").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle(),
  ]);
  if (profile.error || !profile.data) throw new AccountError(503, "Your profile could not be read. Check that database migration 0015 is applied.");
  const row = profile.data as Record<string, unknown>;
  const user = account.data?.user ?? null;
  const app = (user?.app_metadata ?? {}) as Record<string, unknown>;
  const providers = Array.isArray(app.providers) ? app.providers : typeof app.provider === "string" ? [app.provider] : null;
  const spendRow = (spend.data ?? {}) as Record<string, unknown>;
  const mine = ((activity.data ?? []) as Record<string, unknown>[]).find((r) => r.user_id === userId);
  const meta = (user?.user_metadata ?? {}) as Record<string, unknown>;
  return {
    id: userId,
    email: (typeof row.email === "string" && row.email) || ctx.email,
    name: String(row.full_name || meta.full_name || ctx.email.split("@")[0] || "User").slice(0, NAME_MAX),
    jobTitle: typeof row.job_title === "string" && row.job_title ? row.job_title : null,
    role: asRole(row.role),
    workspace: String((workspace.data as { name?: string } | null)?.name ?? "ARIA"),
    createdAt: typeof row.created_at === "string" ? row.created_at : null,
    lastSignInAt: user?.last_sign_in_at ?? null,
    photoVersion: typeof row.photo_updated_at === "string" ? row.photo_updated_at : null,
    // No provider information: assume a password account (the current password is checked anyway).
    passwordSignIn: providers ? providers.includes("email") : true,
    ai: {
      monthUsd: num(spendRow.spent_usd),
      quotaUsd: spendRow.quota_usd === null || spendRow.quota_usd === undefined ? null : num(spendRow.quota_usd),
    },
    activity: activityFrom(mine),
    linkedinPaired: Boolean(bridge.data),
  };
}

/** Name and job title: the profile row, and the account's metadata so every screen agrees. */
export async function updateProfile(ctx: AccountContext, input: { name: string; jobTitle: string }): Promise<void> {
  const name = cleanText(input.name, NAME_MAX);
  if (!name) throw new AccountError(422, "Enter your name.");
  const jobTitle = cleanText(input.jobTitle, JOB_TITLE_MAX);
  const { error } = await ctx.svc.from("profiles").update({ full_name: name, job_title: jobTitle }).eq("id", ctx.userId);
  if (error) throw new AccountError(503, "Your profile could not be saved. Check that database migration 0015 is applied.");
  const meta = await ctx.svc.auth.admin.updateUserById(ctx.userId, { user_metadata: { full_name: name } });
  if (meta.error) console.error(JSON.stringify({ event: "account_metadata_failed", error: meta.error.message.slice(0, 160) }));
}

export async function setPhoto(ctx: AccountContext, bytes: Uint8Array, now = new Date()): Promise<string> {
  if (!bytes.length) throw new AccountError(400, "The photo is empty.");
  if (bytes.length > PHOTO_MAX_BYTES) throw new AccountError(413, "The photo is too large.");
  const type: PhotoType | null = sniffImage(bytes);
  if (!type) throw new AccountError(415, "Use a JPEG, PNG or WebP image.");
  const version = now.toISOString();
  const saved = await ctx.svc.from("user_photos").upsert({
    user_id: ctx.userId,
    workspace_id: ctx.workspaceId,
    content_type: type,
    data: `\\x${Buffer.from(bytes).toString("hex")}`,
    updated_at: version,
  }, { onConflict: "user_id" });
  if (saved.error) throw new AccountError(503, "The photo could not be saved. Check that database migration 0015 is applied.");
  const stamped = await ctx.svc.from("profiles").update({ photo_updated_at: version }).eq("id", ctx.userId);
  if (stamped.error) throw new AccountError(503, "The photo could not be saved.");
  return version;
}

export async function removePhoto(ctx: AccountContext): Promise<void> {
  const removed = await ctx.svc.from("user_photos").delete().eq("user_id", ctx.userId);
  if (removed.error) throw new AccountError(503, "The photo could not be removed.");
  const stamped = await ctx.svc.from("profiles").update({ photo_updated_at: null }).eq("id", ctx.userId);
  if (stamped.error) throw new AccountError(503, "The photo could not be removed.");
}

/** A teammate's photo: the same workspace only (else not found, whoever asks). */
export async function readPhoto(
  ctx: AccountContext,
  userId: string,
): Promise<{ type: PhotoType; bytes: Buffer; version: string } | null> {
  const { data, error } = await ctx.svc.from("user_photos").select("content_type, data, updated_at, workspace_id")
    .eq("user_id", userId).maybeSingle();
  if (error) throw new AccountError(503, "Photos are unavailable right now.");
  const row = data as { content_type: string; data: string; updated_at: string; workspace_id: string } | null;
  if (!row || row.workspace_id !== ctx.workspaceId) return null;
  const hex = typeof row.data === "string" && row.data.startsWith("\\x") ? row.data.slice(2) : "";
  const bytes = Buffer.from(hex, "hex");
  const type = sniffImage(bytes);
  if (!type) return null;
  return { type, bytes, version: row.updated_at };
}

/** Change one's own password: the current one first, then the new one's rules. */
export async function changePassword(ctx: AccountContext, current: string, next: string): Promise<void> {
  const problem = passwordProblem(next, ctx.email);
  if (problem) throw new AccountError(422, problem);
  if (next === current) throw new AccountError(422, "Choose a password different from the current one.");
  if (!ctx.email || !(await verifyCurrentPassword(ctx.email, current))) {
    throw new AccountError(403, "Your current password is not right.");
  }
  const { error } = await ctx.svc.auth.admin.updateUserById(ctx.userId, { password: next });
  if (error) {
    const weak = /password/i.test(error.message);
    throw new AccountError(weak ? 422 : 503, weak ? "This password was refused. Choose a longer or less common one." : "The password could not be changed. Try again.");
  }
}
