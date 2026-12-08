/* ============================================================================
   Campaign autopilot: the product rules shared by the server and the pages.
   No I/O, no React, no server-only import (the pages and tests load it).

   - modes: find only, find and prepare drafts for approval, find and
     contact automatically (ADR 0002 standing approval);
   - schedule: a few presets at an hour of the owner's time zone;
   - reliability constants (retries, back-off, waits);
   - labels and the status a page shows.
   Spec: .scratch/autopilot-product/spec.md.
   ========================================================================== */

export const AUTOPILOT_MODES = ["source", "review", "auto"] as const;
export type AutopilotMode = (typeof AUTOPILOT_MODES)[number];

export const AUTOPILOT_SCHEDULES = ["daily", "weekdays", "twice_weekly", "weekly"] as const;
export type AutopilotSchedule = (typeof AUTOPILOT_SCHEDULES)[number];

export const MODE_COPY: Record<AutopilotMode, { label: string; short: string; description: string }> = {
  source: {
    label: "Find candidates",
    short: "Finds candidates",
    description: "Searches for new candidates on schedule. Nobody is contacted.",
  },
  review: {
    label: "Find and prepare messages",
    short: "Prepares messages",
    description: "Also picks the best candidates and writes their first LinkedIn message. You approve each one in a click; approving sends it.",
  },
  auto: {
    label: "Find and contact automatically",
    short: "Contacts automatically",
    description: "Also sends the first LinkedIn invitation or message from your account, without a click. When it cannot send, the message waits for your approval.",
  },
};

export const SCHEDULE_LABEL: Record<AutopilotSchedule, string> = {
  daily: "Every day",
  weekdays: "Weekdays",
  twice_weekly: "Monday and Thursday",
  weekly: "Every Monday",
};

/** Days of the week a schedule runs on (0 = Sunday). */
const SCHEDULE_DAYS: Record<AutopilotSchedule, readonly number[]> = {
  daily: [0, 1, 2, 3, 4, 5, 6],
  weekdays: [1, 2, 3, 4, 5],
  twice_weekly: [1, 4],
  weekly: [1],
};

/** Search depth: profiles per source and run. */
export const DEPTH_OPTIONS = [
  { value: 5, label: "Light (5 per source)" },
  { value: 10, label: "Standard (10 per source)" },
  { value: 20, label: "Deep (20 per source)" },
] as const;

export const DEFAULT_AUTOPILOT = {
  mode: "review" as AutopilotMode,
  schedule: "weekdays" as AutopilotSchedule,
  runHour: 8,
  sourceLimit: 10,
  contactsPerRun: 3,
  minScore: 70,
};

/* ---- workspace policy (admins) -------------------------------------------- */

export interface WorkspacePolicy {
  /** The workspace switch. Off pauses every autopilot. */
  autopilotEnabled: boolean;
  /** Off: automatic mode prepares drafts for approval instead of sending. */
  autoSendAllowed: boolean;
  /** Automatic LinkedIn contacts per person per rolling 24 h, all campaigns. */
  dailyContactCap: number;
}

export const DAILY_CONTACT_CAP_MAX = 40;
/** No row = the defaults: off until an admin turns it on. */
export const DEFAULT_POLICY: WorkspacePolicy = { autopilotEnabled: false, autoSendAllowed: false, dailyContactCap: 10 };

/* ---- reliability ------------------------------------------------------------ */

/** A contact row that throws is retried this many times, then fails. */
export const CONTACT_MAX_ATTEMPTS = 3;
/** Consecutive errors after which a campaign's running search is closed. */
export const RUN_MAX_FAILURES = 5;
/** The owner's extension has this long to look a profile up; after it, the
 *  message is prepared for approval instead. */
export const LOOKUP_TIMEOUT_MS = 72 * 3600_000;
/** After a search, picks wait for the full profile reads at most this long. */
export const READS_WAIT_MS = 2 * 3600_000;
/** A runner that has not checked in for this long is reported as stopped. */
export const RUNNER_STALE_MS = 5 * 60_000;

/** Why a campaign is not searched (shown live, it clears once fixed). */
export const CAMPAIGN_NOT_READY = "Review the brief and move the campaign to Sourcing or Outreach: no search until then.";

/** Back-off after `failures` consecutive errors: 5 min, doubling, 6 h at most. */
export function retryDelayMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(6 * 3600_000, 5 * 60_000 * 2 ** Math.min(failures - 1, 10));
}

/** "Prepare" mode stops picking while this many drafts still wait. */
export function pendingApprovalCap(contactsPerRun: number): number {
  return Math.max(1, contactsPerRun) * 2;
}

/* ---- schedule (time zones without a library) -------------------------------- */

const DAY_MS = 24 * 3600_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone || timeZone.length > 64) return false;
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** The zone, or UTC when it is unknown (a row written by an older browser). */
export function safeTimeZone(timeZone: string | null | undefined): string {
  return timeZone && isValidTimeZone(timeZone) ? timeZone : "UTC";
}

function wallClock(ts: number, timeZone: string) {
  const parts: Record<string, number> = {};
  for (const p of formatter(timeZone).formatToParts(new Date(ts))) {
    if (p.type !== "literal") parts[p.type] = Number(p.value);
  }
  return { y: parts.year, m: parts.month, d: parts.day, h: parts.hour, mi: parts.minute, s: parts.second };
}

function offsetMs(ts: number, timeZone: string): number {
  const w = wallClock(ts, timeZone);
  return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s) - Math.floor(ts / 1000) * 1000;
}

/** The instant a wall-clock hour of a zone stands for. */
function zonedInstant(y: number, m: number, d: number, hour: number, timeZone: string): number {
  const local = Date.UTC(y, m - 1, d, hour);
  let ts = local - offsetMs(local, timeZone);
  ts = local - offsetMs(ts, timeZone);
  return ts;
}

export interface ScheduleInput {
  schedule: AutopilotSchedule;
  runHour: number;
  timezone: string;
}

function slots(input: ScheduleInput, now: Date, direction: -1 | 1): number[] {
  const tz = safeTimeZone(input.timezone);
  const days = SCHEDULE_DAYS[input.schedule] ?? SCHEDULE_DAYS.daily;
  const hour = Math.min(23, Math.max(0, Math.round(input.runHour)));
  const w = wallClock(now.getTime(), tz);
  const out: number[] = [];
  for (let k = 0; k <= 8; k++) {
    const day = new Date(Date.UTC(w.y, w.m - 1, w.d + direction * k));
    if (!days.includes(day.getUTCDay())) continue;
    out.push(zonedInstant(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hour, tz));
  }
  return out;
}

/** The latest scheduled run at or before `now`. */
export function lastScheduledRun(input: ScheduleInput, now: Date): Date {
  const at = slots(input, now, -1).find((t) => t <= now.getTime());
  return new Date(at ?? now.getTime() - 7 * DAY_MS);
}

/** The first scheduled run after `now`. */
export function nextScheduledRun(input: ScheduleInput, now: Date): Date {
  const at = slots(input, now, 1).find((t) => t > now.getTime());
  return new Date(at ?? now.getTime() + 7 * DAY_MS);
}

/** Due when it never ran, or when a scheduled time passed since its last run. */
export function autopilotDue(input: ScheduleInput & { lastSourceAt: string | null }, now: Date): boolean {
  if (!input.lastSourceAt) return true;
  const last = Date.parse(input.lastSourceAt);
  return !Number.isFinite(last) || last < lastScheduledRun(input, now).getTime();
}

export function hourLabel(hour: number): string {
  return `${String(Math.min(23, Math.max(0, Math.round(hour)))).padStart(2, "0")}:00`;
}

export function scheduleSummary(input: ScheduleInput): string {
  return `${SCHEDULE_LABEL[input.schedule] ?? input.schedule} at ${hourLabel(input.runHour)}`;
}

/* ---- contacts ----------------------------------------------------------------- */

export const CONTACT_STATES = ["selected", "awaiting_lookup", "drafted", "approved", "queued", "sent", "rejected", "skipped", "failed"] as const;
export type AgentContactState = (typeof CONTACT_STATES)[number];
/** States the agent still works on. */
export const OPEN_CONTACT_STATES: readonly AgentContactState[] = ["selected", "awaiting_lookup", "drafted", "queued"];

export const CONTACT_STATE_COPY: Record<AgentContactState, { label: string; tone: "neutral" | "electric" | "warning" | "success" | "danger" }> = {
  selected: { label: "Picked", tone: "electric" },
  awaiting_lookup: { label: "Checking LinkedIn", tone: "electric" },
  drafted: { label: "Waiting for your approval", tone: "warning" },
  approved: { label: "Approved, to send by hand", tone: "warning" },
  queued: { label: "Sending from your LinkedIn", tone: "electric" },
  sent: { label: "Sent", tone: "success" },
  rejected: { label: "Rejected", tone: "neutral" },
  skipped: { label: "Skipped", tone: "neutral" },
  failed: { label: "Failed", tone: "danger" },
};

/* ---- status a page shows --------------------------------------------------- */

export type AutopilotStatusKey = "off" | "paused" | "working" | "attention" | "scheduled";

export interface AutopilotStatus {
  key: AutopilotStatusKey;
  label: string;
  tone: "neutral" | "electric" | "warning" | "success" | "danger";
}

export function autopilotStatus(input: {
  enabled: boolean;
  workspaceOn: boolean;
  runnerOk: boolean;
  working: boolean;
  attention: string | null;
}): AutopilotStatus {
  if (!input.enabled) return { key: "off", label: "Off", tone: "neutral" };
  if (!input.workspaceOn) return { key: "paused", label: "Paused by an admin", tone: "neutral" };
  if (!input.runnerOk) return { key: "attention", label: "Waiting for the agents service", tone: "warning" };
  if (input.attention) return { key: "attention", label: "Needs attention", tone: "warning" };
  if (input.working) return { key: "working", label: "Working", tone: "electric" };
  return { key: "scheduled", label: "Scheduled", tone: "success" };
}

/** "in 3 h", "in 2 days", "5 min ago". */
export function relativeTo(iso: string | null, now: Date): string {
  if (!iso) return "never";
  const diff = Date.parse(iso) - now.getTime();
  const abs = Math.abs(diff);
  const unit = abs < 3600_000 ? [Math.max(1, Math.round(abs / 60_000)), "min"] as const
    : abs < 2 * DAY_MS ? [Math.round(abs / 3600_000), "h"] as const
    : [Math.round(abs / DAY_MS), abs < 2 * DAY_MS ? "day" : "days"] as const;
  const text = `${unit[0]} ${unit[1]}`;
  return diff >= 0 ? `in ${text}` : `${text} ago`;
}

/* ---- what the API sends the pages ------------------------------------------- */

export interface AutopilotServerState {
  /** AGENTS_ENABLED and AGENT_RUNNER_SECRET on this server. */
  agentsEnabled: boolean;
  /** Last time the agents service ran a tick. */
  runnerSeenAt: string | null;
  bridgeEnabled: boolean;
  /** AGENTS_LINKEDIN_ALLOWLIST size, or null when automatic contacts are not limited. */
  allowlistSize: number | null;
}

export interface AutopilotView {
  campaignId: string;
  enabled: boolean;
  mine: boolean;
  ownerName: string;
  mode: AutopilotMode;
  schedule: AutopilotSchedule;
  runHour: number;
  timezone: string;
  sourceLimit: number;
  contactsPerRun: number;
  minScore: number;
  approvedAt: string;
  lastSourceAt: string | null;
  lastContactAt: string | null;
  /** A search running, or picks being drafted, looked up or sent. */
  working: boolean;
  /** Why it cannot do its job fully right now (null: nothing). */
  attention: string | null;
  /** Drafts it prepared that wait for approval. */
  waiting: number;
}

export interface MissionView {
  id: string;
  campaignId: string;
  kind: "source" | "contact";
  status: string;
  summary: string | null;
  startedAt: string;
  finishedAt: string | null;
  added: number;
}

export interface ContactView {
  campaignId: string;
  candidateId: string;
  state: AgentContactState;
  mode: "review" | "auto";
  kind: "message" | "invitation" | null;
  score: number | null;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
}

export function runnerOk(server: AutopilotServerState, now: Date): boolean {
  if (!server.agentsEnabled) return false;
  return Boolean(server.runnerSeenAt && now.getTime() - Date.parse(server.runnerSeenAt) < RUNNER_STALE_MS);
}

/** Counts over the last 7 days for the Autopilot page. */
export function weekStats(missions: MissionView[], contacts: ContactView[], now: Date) {
  const since = now.getTime() - 7 * DAY_MS;
  const recent = (iso: string | null) => Boolean(iso && Date.parse(iso) >= since);
  return {
    found: missions.filter((m) => m.kind === "source" && recent(m.finishedAt ?? m.startedAt)).reduce((n, m) => n + m.added, 0),
    picked: contacts.filter((c) => recent(c.createdAt)).length,
    waiting: contacts.filter((c) => c.state === "drafted").length,
    sent: contacts.filter((c) => c.state === "sent" && recent(c.updatedAt)).length,
  };
}
