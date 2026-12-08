import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { validateBody } from "@/lib/api/validate";
import { MAX_QUOTA_USD } from "@/lib/users/model";
import {
  UsersError,
  cancelWorkspaceInvitation,
  createWorkspaceUser,
  listWorkspaceUsers,
  newWorkspaceInvitation,
  requireUsersAdmin,
  setWorkspaceUserQuota,
  setWorkspaceUserRole,
} from "@/lib/users/server";

/* Users page (admins only): the workspace's users with their AI spend and
 * activity; create a user (returns a one-time invitation token), change a
 * role or an AI quota, make a new invitation link, cancel an invitation.
 * Spec: .scratch/users-admin/spec.md. */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const UserId = z.string().uuid();
const RoleSchema = z.enum(["admin", "member", "viewer"]);
const Quota = z.number().finite().min(0).max(MAX_QUOTA_USD).multipleOf(0.01).nullable();

const Body = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    email: z.string().trim().toLowerCase().email().max(254),
    name: z.string().trim().max(120),
    role: RoleSchema,
    quotaUsd: Quota,
  }).strict(),
  z.object({ action: z.literal("role"), userId: UserId, role: RoleSchema }).strict(),
  z.object({ action: z.literal("quota"), userId: UserId, quotaUsd: Quota }).strict(),
  z.object({ action: z.literal("invite"), userId: UserId }).strict(),
  z.object({ action: z.literal("cancel"), userId: UserId }).strict(),
]);

const json = (body: Record<string, unknown>, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

function failure(err: unknown) {
  if (err instanceof UsersError) return json({ ok: false, error: err.message }, err.status);
  console.error(JSON.stringify({ event: "users_admin_failed", error: err instanceof Error ? err.name : "unknown" }));
  return json({ ok: false, error: "Users are unavailable right now." }, 503);
}

export async function GET(req: NextRequest) {
  const admin = await requireUsersAdmin(req);
  if (!admin.ok) return admin.response;
  const period = req.nextUrl.searchParams.get("period") === "all" ? "all" : "month";
  try {
    return json({ ok: true, ...(await listWorkspaceUsers(admin.ctx, period)) });
  } catch (err) {
    return failure(err);
  }
}

export async function POST(req: NextRequest) {
  const admin = await requireUsersAdmin(req, { mutation: true });
  if (!admin.ok) return admin.response;
  const parsed = await validateBody(req, Body, { maxBytes: 2_000 });
  if (!parsed.ok) return parsed.response;
  const input = parsed.data;
  try {
    switch (input.action) {
      case "create": {
        const created = await createWorkspaceUser(admin.ctx, input);
        return json({ ok: true, ...created }, 201);
      }
      case "role":
        await setWorkspaceUserRole(admin.ctx, input.userId, input.role);
        return json({ ok: true });
      case "quota":
        await setWorkspaceUserQuota(admin.ctx, input.userId, input.quotaUsd);
        return json({ ok: true });
      case "invite":
        return json({ ok: true, ...(await newWorkspaceInvitation(admin.ctx, input.userId)) });
      case "cancel":
        await cancelWorkspaceInvitation(admin.ctx, input.userId);
        return json({ ok: true });
    }
  } catch (err) {
    return failure(err);
  }
}
