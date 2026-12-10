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
  /** Set by the person on My account. */
  jobTitle: string | null;
  /** Their photo's version (null = no photo): see photoUrl in lib/account/model. */
  photoVersion: string | null;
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

/** True for http(s)://localhost, 127.0.0.1 or [::1] (any port). */
export function isLoopbackOrigin(origin: string): boolean {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname);
  } catch {
    return false;
  }
}

/**
 * The address an invitation link points to: the one the admin's browser uses
 * for ARIA, unless that is this computer (localhost) and the build knows the
 * shared address (NEXT_PUBLIC_APP_URL): a localhost link opens nothing on a
 * teammate's computer.
 */
export function invitationOrigin(browserOrigin: string, configuredUrl: string | undefined): string {
  if (!isLoopbackOrigin(browserOrigin)) return browserOrigin;
  try {
    const configured = new URL((configuredUrl ?? "").trim());
    if ((configured.protocol === "https:" || configured.protocol === "http:") && !isLoopbackOrigin(configured.origin)) {
      return configured.origin;
    }
  } catch {
    /* no shared address configured */
  }
  return browserOrigin;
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

/* ---- The Team table: search, filter, sort, wording ---------------------- */

export type UserFilter = "all" | "active" | "invited";
export type UserSortKey = "name" | "ai" | "sourced" | "outreach" | "lastSignIn";
export type SortDirection = "asc" | "desc";

/** A column's first click: names A-Z, figures and dates biggest / latest first. */
export const DEFAULT_DIRECTION: Record<UserSortKey, SortDirection> = {
  name: "asc",
  ai: "desc",
  sourced: "desc",
  outreach: "desc",
  lastSignIn: "desc",
};

/** "invited" also holds expired links: everyone who has not signed in yet. */
export function matchesFilter(user: WorkspaceUser, filter: UserFilter): boolean {
  if (filter === "all") return true;
  return filter === "active" ? user.status === "active" : user.status !== "active";
}

export function filterCounts(users: WorkspaceUser[]): Record<UserFilter, number> {
  return {
    all: users.length,
    active: users.filter((u) => matchesFilter(u, "active")).length,
    invited: users.filter((u) => matchesFilter(u, "invited")).length,
  };
}

const fold = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function sortValue(user: WorkspaceUser, key: UserSortKey): number | string {
  switch (key) {
    case "name":
      return fold(user.name);
    case "ai":
      return user.monthAiUsd;
    case "sourced":
      return user.activity.candidatesAdded;
    case "outreach":
      return user.activity.invitationsSent + user.activity.messagesSent;
    case "lastSignIn":
      return user.lastSignInAt ? Date.parse(user.lastSignInAt) : Number.NEGATIVE_INFINITY;
  }
}

/** The rows shown: search (name or email, accents ignored), filter, then sort; ties by name. */
export function visibleUsers(
  users: WorkspaceUser[],
  view: { query: string; filter: UserFilter; sort: UserSortKey; direction: SortDirection },
): WorkspaceUser[] {
  const query = fold(view.query.trim());
  const sign = view.direction === "asc" ? 1 : -1;
  return users
    .filter((u) => matchesFilter(u, view.filter))
    .filter((u) => !query || fold(`${u.name} ${u.email}`).includes(query))
    .sort((a, b) => {
      const x = sortValue(a, view.sort);
      const y = sortValue(b, view.sort);
      const order = typeof x === "string" ? x.localeCompare(String(y)) : x === y ? 0 : x < (y as number) ? -1 : 1;
      return order * sign || fold(a.name).localeCompare(fold(b.name));
    });
}

/** The only admin of the workspace: their role cannot change (the server refuses it too). */
export function isSoleAdmin(users: WorkspaceUser[], user: WorkspaceUser): boolean {
  return user.role === "admin" && users.filter((u) => u.role === "admin").length === 1;
}

/** "Never", "Just now", "12 min ago", "3 h ago", "Yesterday", "4 days ago", then the date. */
export function relativeTime(iso: string | null, now: Date): string {
  if (!iso) return "Never";
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "Never";
  const minutes = Math.max(0, Math.round((now.getTime() - then) / 60_000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  return new Date(then).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: days > 300 ? "numeric" : undefined });
}

/** "expires today", "expires tomorrow", "expires in 6 days". */
export function expiresIn(iso: string | null, now: Date): string {
  if (!iso) return "expired";
  const days = Math.ceil((Date.parse(iso) - now.getTime()) / 86_400_000);
  if (days <= 0) return "expired";
  if (days === 1) return "expires within a day";
  return `expires in ${days} days`;
}

/** The quota meter: how full, its tone, and the line under it. */
export function quotaMeter(spentUsd: number, quotaUsd: number | null): {
  ratio: number;
  tone: "electric" | "success" | "warning" | "danger";
  note: string;
} {
  if (quotaUsd === null) return { ratio: 0, tone: "electric", note: "No personal limit" };
  const ratio = quotaUsd === 0 ? 1 : Math.min(1, spentUsd / quotaUsd);
  if (ratio >= 1) return { ratio, tone: "danger", note: "Used up: AI calls refused" };
  const left = `$${(quotaUsd - spentUsd).toFixed(2)} left`;
  return ratio >= 0.8 ? { ratio, tone: "warning", note: `Almost used: ${left}` } : { ratio, tone: "success", note: left };
}

/** Two letters for the avatar: first and last name, else the email. */
export function initials(name: string, email: string): string {
  const words = name.trim().split(/[\s._-]+/).filter(Boolean);
  const letters = words.length >= 2 ? `${words[0][0]}${words[words.length - 1][0]}` : (words[0] ?? email).slice(0, 2);
  return letters.toUpperCase();
}
