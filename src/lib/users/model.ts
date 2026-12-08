/* ============================================================================
   Users page model (shared by the admin route and the page; no server code).
   Spec: .scratch/users-admin/spec.md.
   ========================================================================== */

import type { Role } from "@/lib/types";

/** active: has signed in (or set a password); invited: a link is waiting;
 *  expired: never signed in and no usable link (make a new one). */
export type UserStatus = "active" | "invited" | "expired";

export type ActivityPeriod = "month" | "all";

export interface UserActivity {
  aiUsd: number;
  aiCalls: number;
  sourcingRuns: number;
  candidatesFound: number;
  /** New candidates the user's sourcing runs added to campaigns. */
  candidatesAdded: number;
  /** LinkedIn profiles their extension read in full. */
  profilesRead: number;
  invitationsSent: number;
  messagesSent: number;
}

export interface WorkspaceUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  status: UserStatus;
  createdAt: string | null;
  lastSignInAt: string | null;
  /** The pending invitation's expiry, when one is waiting. */
  invitationExpiresAt: string | null;
  /** Monthly AI quota in USD; null = no personal limit. */
  quotaUsd: number | null;
  /** AI spend this UTC month (the quota's month), whatever the period shown. */
  monthAiUsd: number;
  /** Activity over the period asked for. */
  activity: UserActivity;
  linkedinPaired: boolean;
  isSelf: boolean;
}

export interface UsersReport {
  period: ActivityPeriod;
  since: string;
  users: WorkspaceUser[];
  /** Only this email domain can be invited (NEXT_PUBLIC_ALLOWED_EMAIL_DOMAIN), when set. */
  allowedDomain: string | null;
  invitationDays: number;
}

export const INVITATION_DAYS = 7;
export const MIN_PASSWORD_LENGTH = 10;
export const MAX_QUOTA_USD = 10_000;

export const EMPTY_ACTIVITY: UserActivity = {
  aiUsd: 0,
  aiCalls: 0,
  sourcingRuns: 0,
  candidatesFound: 0,
  candidatesAdded: 0,
  profilesRead: 0,
  invitationsSent: 0,
  messagesSent: 0,
};

export function userStatus(input: {
  lastSignInAt: string | null;
  invitationAccepted: boolean;
  pendingInvitationExpiresAt: string | null;
  now: Date;
}): UserStatus {
  if (input.lastSignInAt || input.invitationAccepted) return "active";
  if (input.pendingInvitationExpiresAt && Date.parse(input.pendingInvitationExpiresAt) > input.now.getTime()) return "invited";
  return "expired";
}

/** Quota input from the page: blank = no limit; otherwise dollars, two decimals. */
export function parseQuotaInput(raw: string): { ok: true; value: number | null } | { ok: false; error: string } {
  const text = raw.trim().replace(/^\$/, "").replace(",", ".");
  if (!text) return { ok: true, value: null };
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(text)) return { ok: false, error: "Enter an amount in dollars, e.g. 10 or 7.50, or leave it empty for no limit." };
  const value = Number(text);
  if (value > MAX_QUOTA_USD) return { ok: false, error: `At most $${MAX_QUOTA_USD.toLocaleString("en-US")} a month.` };
  return { ok: true, value };
}

/** Why a password is refused, or null when it is fine. */
export function passwordProblem(password: string, email = ""): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password.length > 72) return "Use at most 72 characters.";
  if (/^\s|\s$/.test(password)) return "No space at the start or the end.";
  const local = email.split("@")[0]?.toLowerCase() ?? "";
  if (local.length >= 3 && password.toLowerCase().includes(local)) return "Do not use your email address in your password.";
  return null;
}

/** The invitation link, built by the admin's browser on the address it uses for ARIA. */
export function invitationLink(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, "")}/auth/invite#token=${encodeURIComponent(token)}`;
}

/** The token in an invitation link's fragment ("#token=..."), or null. */
export function tokenFromHash(hash: string): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const token = params.get("token");
  return token && INVITATION_TOKEN.test(token) ? token : null;
}

/** aria_inv_ + 43 base64url characters (32 random bytes). */
export const INVITATION_TOKEN = /^aria_inv_[A-Za-z0-9_-]{43}$/;
