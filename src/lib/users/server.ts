/* ============================================================================
   Users page, server side (spec: .scratch/users-admin/spec.md).

   Every read and write goes through the service client after a check made
   here: an admin of the workspace (Users page), or an invitation token
   (invitation page). Accounts are created and given a password through the
   GoTrue admin API; roles live in public.profiles, quotas in
   public.user_ai_quotas, invitation links in public.user_invitations (hash
   only), activity comes from public.workspace_user_activity.
   ========================================================================== */

import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import type { User } from "@supabase/supabase-js";
import { isSameOriginRequest } from "@/lib/api/same-origin-json";
import { monthStartUtc } from "@/lib/ai/spend";
import { checkRateLimit, rateLimitKey } from "@/lib/rate-limit";
import { ALLOWED_EMAIL_DOMAIN, prodFailClosed, supabaseEnabled } from "@/lib/supabase/config";
import { getServerSupabase, getServiceSupabase } from "@/lib/supabase/server";
import type { Role } from "@/lib/types";
import {
  EMPTY_ACTIVITY,
  INVITATION_DAYS,
  INVITATION_TOKEN,
  passwordProblem,
  userStatus,
  type ActivityPeriod,
  type UserActivity,
  type UsersReport,
  type WorkspaceUser,
} from "./model";

type Svc = NonNullable<ReturnType<typeof getServiceSupabase>>;

export interface UsersAdminContext {
  svc: Svc;
  userId: string;
  workspaceId: string;
}

/** A refusal the route turns into JSON as is. */
export class UsersError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const json = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/* ---- Invitation tokens --------------------------------------------------- */

export function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** 32 random bytes; only the SHA-256 is stored. */
export function newInvitationToken(): { token: string; hash: string } {
  const token = `aria_inv_${randomBytes(32).toString("base64url")}`;
  return { token, hash: hashInvitationToken(token) };
}

/* ---- The admin check ----------------------------------------------------- */

export async function requireUsersAdmin(
  req: NextRequest,
  options: { mutation?: boolean } = {},
): Promise<{ ok: true; ctx: UsersAdminContext } | { ok: false; response: Response }> {
  const prodBlock = prodFailClosed();
  if (prodBlock) return { ok: false, response: prodBlock };
  if (!supabaseEnabled) {
    return { ok: false, response: json(503, { ok: false, error: "User accounts need the Supabase backend (docker compose up)." }) };
  }
  if (options.mutation && !isSameOriginRequest(req)) {
    return { ok: false, response: json(403, { ok: false, error: "Cross-origin request refused." }) };
  }
  const session = await getServerSupabase();
  if (!session) return { ok: false, response: json(503, { ok: false, error: "Authentication unavailable." }) };
  const { data: { user } } = await session.auth.getUser();
  if (!user) return { ok: false, response: json(401, { ok: false, error: "Not authenticated." }) };
  const rl = await checkRateLimit(rateLimitKey(req, "users-admin", user.id), { windowMs: 60_000, max: 60 });
  if (!rl.ok) return { ok: false, response: json(429, { ok: false, error: "Too many requests. Try again in a minute." }) };
  const [role, workspace] = await Promise.all([session.rpc("current_profile_role"), session.rpc("current_workspace_id")]);
  if (role.error || role.data !== "admin") return { ok: false, response: json(403, { ok: false, error: "Admins only." }) };
  if (workspace.error || typeof workspace.data !== "string" || !workspace.data) {
    return { ok: false, response: json(400, { ok: false, error: "Workspace not found." }) };
  }
  const svc = getServiceSupabase();
  if (!svc) return { ok: false, response: json(503, { ok: false, error: "Service client unavailable." }) };
  return { ok: true, ctx: { svc, userId: user.id, workspaceId: workspace.data } };
}

/* ---- Reading ------------------------------------------------------------- */

interface ProfileRow {
  id: string;
  email: string | null;
  full_name: string | null;
  role: string;
  created_at: string | null;
  job_title?: string | null;
  photo_updated_at?: string | null;
}

interface InvitationRow {
  id: string;
  user_id: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

interface ActivityRow {
  user_id: string;
  ai_usd: number | string;
  ai_calls: number | string;
  sourcing_runs: number | string;
  candidates_found: number | string;
  candidates_added: number | string;
  profiles_read: number | string;
  invitations_sent: number | string;
  messages_sent: number | string;
}

const num = (value: unknown) => {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0;
};

const asRole = (value: string): Role => (value === "admin" || value === "member" || value === "viewer" ? value : "viewer");

function activityFrom(row: ActivityRow | undefined): UserActivity {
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

function must<T>(result: { data: T | null; error: { message: string } | null }, what: string): T {
  if (result.error) {
    console.error(JSON.stringify({ event: "users_read_failed", what, error: result.error.message.slice(0, 160) }));
    throw new UsersError(503, `${what} are unavailable. Check that database migration 0013 is applied.`);
  }
  return (result.data ?? ([] as unknown)) as T;
}

async function activity(svc: Svc, workspaceId: string, since: string): Promise<Map<string, ActivityRow>> {
  const rows = must<ActivityRow[]>(await svc.rpc("workspace_user_activity", { p_workspace_id: workspaceId, p_since: since }), "User activity figures");
  return new Map(rows.map((row) => [row.user_id, row]));
}

async function authUsers(svc: Svc, ids: string[]): Promise<Map<string, User>> {
  const found = new Map<string, User>();
  await Promise.all(ids.map(async (id) => {
    const { data, error } = await svc.auth.admin.getUserById(id);
    if (!error && data.user) found.set(id, data.user);
  }));
  return found;
}

function displayName(profile: ProfileRow, auth: User | undefined): string {
  const meta = auth?.user_metadata as Record<string, unknown> | undefined;
  const fromMeta = typeof meta?.full_name === "string" ? meta.full_name : typeof meta?.name === "string" ? meta.name : "";
  return (fromMeta || profile.full_name || (profile.email ?? "").split("@")[0] || "User").slice(0, 120);
}

export async function listWorkspaceUsers(ctx: UsersAdminContext, period: ActivityPeriod, now = new Date()): Promise<UsersReport> {
  const { svc, workspaceId } = ctx;
  const monthStart = monthStartUtc(now);
  const since = period === "month" ? monthStart : "1970-01-01T00:00:00.000Z";
  const [profiles, quotas, invitations, periodActivity, monthActivity, accounts] = await Promise.all([
    svc.from("profiles").select("id, email, full_name, role, created_at, job_title, photo_updated_at").eq("workspace_id", workspaceId).limit(500)
      .then((r) => must<ProfileRow[]>(r, "Users")),
    svc.from("user_ai_quotas").select("user_id, monthly_usd").eq("workspace_id", workspaceId)
      .then((r) => must<{ user_id: string; monthly_usd: number | string }[]>(r, "AI quotas")),
    svc.from("user_invitations").select("id, user_id, expires_at, accepted_at, revoked_at, created_at")
      .eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(2000)
      .then((r) => must<InvitationRow[]>(r, "Invitations")),
    activity(svc, workspaceId, since),
    period === "month" ? null : activity(svc, workspaceId, monthStart),
    svc.from("linkedin_bridge_accounts").select("user_id").eq("workspace_id", workspaceId)
      .then((r) => (r.error ? [] : ((r.data ?? []) as { user_id: string }[]))),
  ]);
  const auth = await authUsers(svc, profiles.map((p) => p.id));
  const quotaBy = new Map(quotas.map((q) => [q.user_id, num(q.monthly_usd)]));
  const paired = new Set(accounts.map((a) => a.user_id));
  const users: WorkspaceUser[] = profiles.map((profile) => {
    const mine = invitations.filter((i) => i.user_id === profile.id);
    const pending = mine.find((i) => !i.accepted_at && !i.revoked_at && Date.parse(i.expires_at) > now.getTime()) ?? null;
    const account = auth.get(profile.id);
    const lastSignInAt = account?.last_sign_in_at ?? null;
    const periodRow = activityFrom(periodActivity.get(profile.id));
    return {
      id: profile.id,
      email: profile.email ?? account?.email ?? "",
      name: displayName(profile, account),
      jobTitle: profile.job_title || null,
      photoVersion: profile.photo_updated_at || null,
      role: asRole(profile.role),
      status: userStatus({ lastSignInAt, invitationAccepted: mine.some((i) => i.accepted_at), pendingInvitationExpiresAt: pending?.expires_at ?? null, now }),
      createdAt: profile.created_at,
      lastSignInAt,
      invitationExpiresAt: pending?.expires_at ?? null,
      quotaUsd: quotaBy.has(profile.id) ? quotaBy.get(profile.id)! : null,
      monthAiUsd: monthActivity ? activityFrom(monthActivity.get(profile.id)).aiUsd : periodRow.aiUsd,
      activity: periodRow,
      linkedinPaired: paired.has(profile.id),
      isSelf: profile.id === ctx.userId,
    };
  });
  users.sort((a, b) => Number(b.isSelf) - Number(a.isSelf) || a.name.localeCompare(b.name));
  return {
    period,
    since,
    users,
    allowedDomain: ALLOWED_EMAIL_DOMAIN ? ALLOWED_EMAIL_DOMAIN.toLowerCase() : null,
    invitationDays: INVITATION_DAYS,
  };
}

/* ---- Writing ------------------------------------------------------------- */

async function workspaceProfile(ctx: UsersAdminContext, userId: string): Promise<ProfileRow> {
  const { data, error } = await ctx.svc.from("profiles").select("id, email, full_name, role, created_at")
    .eq("id", userId).eq("workspace_id", ctx.workspaceId).maybeSingle();
  if (error) throw new UsersError(503, "Users are unavailable right now.");
  if (!data) throw new UsersError(404, "This user is not in your workspace.");
  return data as ProfileRow;
}

/** Never signed in and never accepted an invitation: a link may be made or the account removed. */
async function assertNeverUsed(ctx: UsersAdminContext, userId: string): Promise<void> {
  const [{ data: account, error }, accepted] = await Promise.all([
    ctx.svc.auth.admin.getUserById(userId),
    ctx.svc.from("user_invitations").select("id").eq("user_id", userId).not("accepted_at", "is", null).limit(1),
  ]);
  if (error || !account.user) throw new UsersError(503, "The account could not be read.");
  if (accepted.error) throw new UsersError(503, "Invitations are unavailable. Check that database migration 0013 is applied.");
  if (account.user.last_sign_in_at || (accepted.data ?? []).length) {
    throw new UsersError(409, "This person already uses ARIA. An invitation link is only for someone who has never signed in.");
  }
}

async function issueInvitation(ctx: UsersAdminContext, userId: string, now = new Date()): Promise<{ token: string; expiresAt: string }> {
  const revoked = await ctx.svc.from("user_invitations").update({ revoked_at: now.toISOString() })
    .eq("user_id", userId).is("accepted_at", null).is("revoked_at", null);
  if (revoked.error) throw new UsersError(503, "Invitations are unavailable. Check that database migration 0013 is applied.");
  const { token, hash } = newInvitationToken();
  const expiresAt = new Date(now.getTime() + INVITATION_DAYS * 86_400_000).toISOString();
  const { error } = await ctx.svc.from("user_invitations").insert({
    user_id: userId,
    workspace_id: ctx.workspaceId,
    token_hash: hash,
    created_by: ctx.userId,
    created_at: now.toISOString(),
    expires_at: expiresAt,
  });
  if (error) throw new UsersError(503, "The invitation could not be saved.");
  return { token, expiresAt };
}

export function emailDomainAllowed(email: string, allowedDomain = ALLOWED_EMAIL_DOMAIN): boolean {
  return !allowedDomain || email.toLowerCase().endsWith(`@${allowedDomain.toLowerCase()}`);
}

async function saveQuota(ctx: UsersAdminContext, userId: string, quotaUsd: number | null): Promise<void> {
  const result = quotaUsd === null
    ? await ctx.svc.from("user_ai_quotas").delete().eq("user_id", userId).eq("workspace_id", ctx.workspaceId)
    : await ctx.svc.from("user_ai_quotas").upsert({
      user_id: userId,
      workspace_id: ctx.workspaceId,
      monthly_usd: quotaUsd,
      updated_by: ctx.userId,
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id" });
  if (result.error) throw new UsersError(503, "The AI quota could not be saved. Check that database migration 0013 is applied.");
}

export async function createWorkspaceUser(
  ctx: UsersAdminContext,
  input: { email: string; name: string; role: Role; quotaUsd: number | null },
): Promise<{ userId: string; token: string; expiresAt: string }> {
  const email = input.email.trim().toLowerCase();
  if (!emailDomainAllowed(email)) {
    throw new UsersError(422, `Only @${ALLOWED_EMAIL_DOMAIN.toLowerCase()} addresses can sign in to this ARIA.`);
  }
  const name = input.name.trim() || email.split("@")[0];
  const created = await ctx.svc.auth.admin.createUser({ email, email_confirm: true, user_metadata: { full_name: name } });
  if (created.error || !created.data.user) {
    const exists = created.error && (created.error.status === 422 || /already|exists|registered/i.test(created.error.message));
    throw new UsersError(exists ? 409 : 503, exists
      ? "An account with this email already exists. If it is in your workspace, it is in the list."
      : "The account could not be created.");
  }
  const userId = created.data.user.id;
  const undo = async () => { await ctx.svc.auth.admin.deleteUser(userId).catch(() => undefined); };
  const profile = await ctx.svc.from("profiles").insert({
    id: userId,
    email,
    full_name: name,
    workspace_id: ctx.workspaceId,
    role: input.role,
  });
  if (profile.error) {
    await undo();
    throw new UsersError(503, "The account could not be added to your workspace.");
  }
  try {
    if (input.quotaUsd !== null) await saveQuota(ctx, userId, input.quotaUsd);
    const invitation = await issueInvitation(ctx, userId);
    return { userId, ...invitation };
  } catch (cause) {
    await undo();
    throw cause;
  }
}

export async function setWorkspaceUserRole(ctx: UsersAdminContext, userId: string, role: Role): Promise<void> {
  const { data, error } = await ctx.svc.rpc("set_workspace_member_role", { p_workspace_id: ctx.workspaceId, p_user_id: userId, p_role: role });
  if (error) throw new UsersError(503, "The role could not be changed. Check that database migration 0013 is applied.");
  if (data === "not_found") throw new UsersError(404, "This user is not in your workspace.");
  if (data === "last_admin") throw new UsersError(409, "A workspace keeps at least one admin: make someone else admin first.");
  if (data !== "ok") throw new UsersError(400, "That role does not exist.");
}

export async function setWorkspaceUserQuota(ctx: UsersAdminContext, userId: string, quotaUsd: number | null): Promise<void> {
  await workspaceProfile(ctx, userId);
  await saveQuota(ctx, userId, quotaUsd);
}

export async function newWorkspaceInvitation(ctx: UsersAdminContext, userId: string): Promise<{ token: string; expiresAt: string }> {
  await workspaceProfile(ctx, userId);
  await assertNeverUsed(ctx, userId);
  return issueInvitation(ctx, userId);
}

/** Cancel an invitation: the account was never used, so it is deleted. */
export async function cancelWorkspaceInvitation(ctx: UsersAdminContext, userId: string): Promise<void> {
  if (userId === ctx.userId) throw new UsersError(409, "You cannot remove your own account.");
  await workspaceProfile(ctx, userId);
  await assertNeverUsed(ctx, userId);
  const { error } = await ctx.svc.auth.admin.deleteUser(userId);
  if (error) throw new UsersError(503, "The account could not be removed.");
}

/* ---- The invitation page ------------------------------------------------- */

export type InvitationCheck =
  | { status: "valid"; email: string; name: string; workspace: string; expiresAt: string }
  | { status: "expired" | "used" | "unknown" };

interface InvitationLookup {
  invitation: InvitationRow & { workspace_id: string };
  profile: ProfileRow | null;
  workspace: string;
}

async function lookupInvitation(svc: Svc, token: string): Promise<InvitationLookup | null> {
  if (!INVITATION_TOKEN.test(token)) return null;
  const { data, error } = await svc.from("user_invitations")
    .select("id, user_id, workspace_id, expires_at, accepted_at, revoked_at, created_at")
    .eq("token_hash", hashInvitationToken(token)).maybeSingle();
  if (error) throw new UsersError(503, "Invitations are unavailable right now.");
  if (!data) return null;
  const invitation = data as InvitationRow & { workspace_id: string };
  const [profile, workspace] = await Promise.all([
    svc.from("profiles").select("id, email, full_name, role, created_at").eq("id", invitation.user_id)
      .eq("workspace_id", invitation.workspace_id).maybeSingle(),
    svc.from("workspaces").select("name").eq("id", invitation.workspace_id).maybeSingle(),
  ]);
  return {
    invitation,
    profile: (profile.data as ProfileRow | null) ?? null,
    workspace: ((workspace.data as { name?: string } | null)?.name ?? "ARIA").slice(0, 120),
  };
}

function lookupStatus(found: InvitationLookup | null, now: Date): "valid" | "expired" | "used" | "unknown" {
  if (!found || !found.profile) return "unknown";
  if (found.invitation.accepted_at || found.invitation.revoked_at) return "used";
  if (Date.parse(found.invitation.expires_at) <= now.getTime()) return "expired";
  return "valid";
}

export async function checkInvitation(svc: Svc, token: string, now = new Date()): Promise<InvitationCheck> {
  const found = await lookupInvitation(svc, token);
  const status = lookupStatus(found, now);
  if (status !== "valid") return { status };
  if (!found?.profile) return { status: "unknown" };
  return {
    status,
    email: found.profile.email ?? "",
    name: (found.profile.full_name ?? "").slice(0, 120),
    workspace: found.workspace,
    expiresAt: found.invitation.expires_at,
  };
}

/** Set the invited person's password. Single use: the link is claimed first,
 *  and released again if the password cannot be set. */
export async function acceptInvitation(svc: Svc, token: string, password: string, now = new Date()): Promise<{ email: string; role: Role }> {
  const found = await lookupInvitation(svc, token);
  const status = lookupStatus(found, now);
  if (status !== "valid" || !found?.profile) {
    throw new UsersError(410, status === "expired"
      ? "This invitation link has expired. Ask your ARIA admin for a new one."
      : "This invitation link is no longer valid. Ask your ARIA admin for a new one.");
  }
  const email = found.profile.email ?? "";
  const problem = passwordProblem(password, email);
  if (problem) throw new UsersError(422, problem);
  const account = await svc.auth.admin.getUserById(found.invitation.user_id);
  if (account.error || !account.data.user) throw new UsersError(503, "The account could not be read.");
  if (account.data.user.last_sign_in_at) throw new UsersError(409, "This account is already active: sign in with your password.");

  const claimed = await svc.from("user_invitations").update({ accepted_at: now.toISOString() })
    .eq("id", found.invitation.id).is("accepted_at", null).is("revoked_at", null).gt("expires_at", now.toISOString())
    .select("id");
  if (claimed.error) throw new UsersError(503, "Invitations are unavailable right now.");
  if (!(claimed.data ?? []).length) throw new UsersError(410, "This invitation link is no longer valid. Ask your ARIA admin for a new one.");

  const updated = await svc.auth.admin.updateUserById(found.invitation.user_id, { password, email_confirm: true });
  if (updated.error) {
    await svc.from("user_invitations").update({ accepted_at: null }).eq("id", found.invitation.id);
    const weak = /password/i.test(updated.error.message);
    throw new UsersError(weak ? 422 : 503, weak ? "This password was refused. Choose a longer or less common one." : "The password could not be set. Try again.");
  }
  // Any other link still open for this person is now useless.
  await svc.from("user_invitations").update({ revoked_at: now.toISOString() })
    .eq("user_id", found.invitation.user_id).is("accepted_at", null).is("revoked_at", null);
  return { email, role: asRole(found.profile.role) };
}
