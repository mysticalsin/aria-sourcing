/* ============================================================================
   My account (owner 2026-12-08): the signed-in person's own profile — name,
   job title, photo, password — and what they used this month (AI against
   their quota, sourcing, LinkedIn). Shared by the routes and the page; no
   server code here.
   ========================================================================== */

import type { Role } from "@/lib/types";
import type { UserActivity } from "@/lib/users/model";

export const NAME_MAX = 120;
export const JOB_TITLE_MAX = 80;
/** The browser crops and resizes to PHOTO_SIZE before upload; the server takes at most PHOTO_MAX_BYTES. */
export const PHOTO_SIZE = 256;
export const PHOTO_MAX_BYTES = 300_000;
export type PhotoType = "image/jpeg" | "image/png" | "image/webp";

/** Fired on window when the signed-in person's name, title or photo changed (menu, lists refresh). */
export const ACCOUNT_CHANGED_EVENT = "aria:account-changed";

export interface AccountReport {
  id: string;
  email: string;
  name: string;
  jobTitle: string | null;
  role: Role;
  workspace: string;
  createdAt: string | null;
  lastSignInAt: string | null;
  /** photo_updated_at: the photo URL's version; null = no photo. */
  photoVersion: string | null;
  /** Signs in with a password (not only Microsoft): can change it here. */
  passwordSignIn: boolean;
  ai: { monthUsd: number; quotaUsd: number | null };
  /** This UTC month. */
  activity: UserActivity;
  linkedinPaired: boolean;
}

/** Where a person's photo is served (same workspace only); the version busts the cache. */
export function photoUrl(userId: string, version: string): string {
  return `/api/account/photo/${encodeURIComponent(userId)}?v=${encodeURIComponent(version)}`;
}

/** Collapse spaces and cut control characters; empty = null. */
export function cleanText(raw: string, max: number): string | null {
  // eslint-disable-next-line no-control-regex
  const text = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
}

/** Why a profile edit is refused, or null. */
export function profileProblem(input: { name: string; jobTitle: string }): string | null {
  if (!cleanText(input.name, NAME_MAX)) return "Enter your name.";
  if (input.name.trim().length > NAME_MAX) return `Your name is too long (${NAME_MAX} characters at most).`;
  if (input.jobTitle.trim().length > JOB_TITLE_MAX) return `Your job title is too long (${JOB_TITLE_MAX} characters at most).`;
  return null;
}

/** The image type from its first bytes, never from what the browser claims. */
export function sniffImage(bytes: Uint8Array): PhotoType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)) return "image/png";
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
  ) return "image/webp";
  return null;
}

/** The square crop of a w x h image: the largest centred square. */
export function centreSquare(width: number, height: number): { x: number; y: number; size: number } {
  const size = Math.min(width, height);
  return { x: Math.round((width - size) / 2), y: Math.round((height - size) / 2), size };
}
