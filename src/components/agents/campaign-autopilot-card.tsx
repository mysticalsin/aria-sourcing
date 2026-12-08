"use client";

import * as React from "react";
import Link from "next/link";
import { Bot, CalendarClock, Pencil, Play, Power, Send, ShieldCheck, Sparkles, UserSearch } from "lucide-react";
import { Badge, Button, Card, CardBody, Field, Select, useConfirm, useToast } from "@/components/ui";
import { cn } from "@/lib/utils";
import {
  CONTACT_STATE_COPY,
  DEFAULT_AUTOPILOT,
  DEPTH_OPTIONS,
  MODE_COPY,
  SCHEDULE_LABEL,
  AUTOPILOT_SCHEDULES,
  autopilotStatus,
  hourLabel,
  nextScheduledRun,
  relativeTo,
  runnerOk,
  scheduleSummary,
  type AutopilotMode,
  type AutopilotSchedule,
  type AutopilotServerState,
  type AutopilotView,
  type ContactView,
  type MissionView,
  type WorkspacePolicy,
} from "@/lib/agents/autopilot-model";

/* The campaign's Autopilot: what it does, whether it is on, what it did, and
   its setup (mode, schedule, depth, contacts, threshold). Server:
   /api/agent/autopilot. Spec: .scratch/autopilot-product/spec.md. */

export interface AutopilotPayload {
  ok: boolean;
  error?: string;
  server: AutopilotServerState;
  policy: WorkspacePolicy;
  autopilot: AutopilotView | null;
  missions: MissionView[];
  contacts: ContactView[];
  viewer: { linkedinConnected: boolean; delegationActive: boolean };
  permissions: { admin: boolean; source: boolean };
}

interface Form {
  mode: AutopilotMode;
  schedule: AutopilotSchedule;
  runHour: number;
  sourceLimit: number;
  contactsPerRun: number;
  minScore: number;
}

const MODE_ICON: Record<AutopilotMode, React.ReactNode> = {
  source: <UserSearch className="h-4 w-4" aria-hidden />,
  review: <ShieldCheck className="h-4 w-4" aria-hidden />,
  auto: <Send className="h-4 w-4" aria-hidden />,
};

const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: hourLabel(h) }));
const SCORES = [60, 65, 70, 75, 80, 85, 90].map((s) => ({ value: String(s), label: `${s} or more` }));
const CONTACTS = [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: `${n} per run` }));

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export async function postAutopilot(body: Record<string, unknown>): Promise<{ ok: boolean; error?: string; cancelled?: number; released?: number }> {
  const res = await fetch("/api/agent/autopilot", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const out = (await res.json().catch(() => ({ ok: false }))) as { ok: boolean; error?: string; cancelled?: number; released?: number };
  return res.ok ? out : { ...out, ok: false, error: out.error ?? "The change was not saved." };
}

/** One line per mission, in words. */
export function missionLine(m: MissionView): string {
  const what = m.kind === "source" ? "Search" : "Picks";
  if (m.status === "running") return `${what}: ${m.summary ?? "in progress"}`;
  return `${what}: ${m.summary ?? m.status}`;
}

function formFrom(view: AutopilotView | null): Form {
  if (!view) return { mode: DEFAULT_AUTOPILOT.mode, schedule: DEFAULT_AUTOPILOT.schedule, runHour: DEFAULT_AUTOPILOT.runHour,
    sourceLimit: DEFAULT_AUTOPILOT.sourceLimit, contactsPerRun: DEFAULT_AUTOPILOT.contactsPerRun, minScore: DEFAULT_AUTOPILOT.minScore };
  return { mode: view.mode, schedule: view.schedule, runHour: view.runHour, sourceLimit: view.sourceLimit, contactsPerRun: view.contactsPerRun, minScore: view.minScore };
}

export function CampaignAutopilotCard({
  campaignId,
  candidateName,
  onOpenCandidate,
}: {
  campaignId: string;
  candidateName: (id: string) => string;
  onOpenCandidate?: (id: string) => void;
}) {
  const { toast } = useToast();
  const confirm = useConfirm();
  const [data, setData] = React.useState<AutopilotPayload | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [editing, setEditing] = React.useState(false);
  const [form, setForm] = React.useState<Form>(formFrom(null));
  const [consent, setConsent] = React.useState(false);
  const [now, setNow] = React.useState(() => new Date());
  // Opened from the Autopilot page's "set up" link: show the setup once.
  const openedFromLink = React.useRef(false);

  const load = React.useCallback(async () => {
    try {
      const res = await fetch(`/api/agent/autopilot?campaignId=${encodeURIComponent(campaignId)}`, { cache: "no-store" });
      const body = (await res.json()) as AutopilotPayload;
      if (!body.ok) {
        setError(body.error ?? "Autopilot unavailable.");
        return;
      }
      setError(null);
      setData(body);
      setNow(new Date());
      if (!openedFromLink.current) {
        openedFromLink.current = true;
        if (!body.autopilot?.enabled && body.policy.autopilotEnabled && body.permissions.source && window.location.hash === "#campaign-autopilot") {
          setForm(formFrom(body.autopilot));
          setConsent(false);
          setEditing(true);
          document.getElementById("campaign-autopilot")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      }
    } catch {
      setError("Autopilot unavailable.");
    }
  }, [campaignId]);

  React.useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const pilot = data?.autopilot ?? null;
  const on = Boolean(pilot?.enabled);
  const lockedByOther = Boolean(pilot?.enabled && !pilot.mine);
  const canManage = Boolean(pilot && (pilot.mine || data?.permissions.admin));

  function startEditing() {
    setForm(formFrom(pilot));
    setConsent(false);
    setEditing(true);
  }

  async function act(body: Record<string, unknown>, success: string) {
    setBusy(true);
    try {
      const out = await postAutopilot(body);
      if (!out.ok) {
        toast({ title: "Not saved", description: out.error ?? "The change was not saved.", variant: "error" });
        return false;
      }
      const back = out.cancelled ? ` ${out.cancelled} LinkedIn send${out.cancelled === 1 ? "" : "s"} cancelled before leaving: ${out.cancelled === 1 ? "it waits" : "they wait"} for approval.` : "";
      toast({ title: success, description: back || undefined, variant: "success" });
      await load();
      return true;
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    const ok = await act(
      { action: "save", campaignId, settings: { ...form, timezone: browserTimeZone() }, ...(form.mode === "auto" ? { consent } : {}) },
      on ? "Autopilot updated" : "Autopilot on: it starts its first search now",
    );
    if (ok) setEditing(false);
  }

  async function turnOff() {
    const yes = await confirm({
      title: "Turn off this autopilot?",
      description: "Its running search stops, candidates it picked but did not draft yet are released, and LinkedIn messages it queued that have not left go back to the approval queue. Drafts already prepared stay in Outreach.",
      confirmLabel: "Turn off",
      danger: true,
    });
    if (yes) await act({ action: "disable", campaignId }, "Autopilot off");
  }

  if (error && !data) {
    return (
      <Card className="mb-6" id="campaign-autopilot" data-tour="autopilot">
        <CardBody className="flex items-center gap-3 text-sm text-muted">
          <Bot className="h-5 w-5" aria-hidden /> Autopilot: {error}
        </CardBody>
      </Card>
    );
  }
  if (!data) {
    return <div className="skeleton mb-6 h-28 rounded-3xl" aria-busy="true" />;
  }

  const workspaceOn = data.policy.autopilotEnabled;
  const runner = runnerOk(data.server, now);
  const status = autopilotStatus({ enabled: on, workspaceOn, runnerOk: runner, working: Boolean(pilot?.working), attention: pilot?.attention ?? null });
  const nextRun = pilot && on ? nextScheduledRun({ schedule: pilot.schedule, runHour: pilot.runHour, timezone: pilot.timezone }, now) : null;
  const lastSearch = data.missions.find((m) => m.kind === "source" && m.status !== "running");
  const runningSearch = data.missions.find((m) => m.kind === "source" && m.status === "running");
  const showEditor = editing;
  const autoBlocked = !data.policy.autoSendAllowed
    ? "Your admin has not allowed automatic sending."
    : !data.server.bridgeEnabled
      ? "The LinkedIn bridge is off on this server."
      : !data.viewer.linkedinConnected
        ? "Connect your LinkedIn first (Settings > Integrations)."
        : null;

  return (
    <Card className="mb-6 overflow-hidden" id="campaign-autopilot" data-tour="autopilot">
      <CardBody className="space-y-4">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-electric-soft text-electric">
              <Bot className="h-5 w-5" aria-hidden />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-bold text-ink">Autopilot</h2>
                <Badge tone={status.tone} dot size="sm">{status.label}</Badge>
              </div>
              <p className="mt-0.5 text-sm text-muted">
                {on && pilot
                  ? `${MODE_COPY[pilot.mode].short} · ${scheduleSummary(pilot)}${nextRun && workspaceOn ? ` · next run ${relativeTo(nextRun.toISOString(), now)}` : ""}${pilot.mine ? "" : ` · run by ${pilot.ownerName}`}`
                  : "Searches for new candidates on a schedule, picks the best and prepares their first message. You start the day with candidates and messages ready to approve."}
              </p>
            </div>
          </div>
          {!on && !editing && workspaceOn && data.permissions.source && !lockedByOther && (
            <Button size="sm" leftIcon={<Sparkles className="h-3.5 w-3.5" aria-hidden />} onClick={startEditing}>Set up autopilot</Button>
          )}
          {on && !editing && canManage && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={busy || !workspaceOn || Boolean(runningSearch)} leftIcon={<Play className="h-3.5 w-3.5" aria-hidden />}
                title={runningSearch ? "A search is running" : undefined} onClick={() => void act({ action: "run-now", campaignId }, "Search queued: it starts within a minute")}>
                Run now
              </Button>
              {pilot?.mine && (
                <Button size="sm" variant="outline" disabled={busy} leftIcon={<Pencil className="h-3.5 w-3.5" aria-hidden />} onClick={startEditing}>Edit</Button>
              )}
              <Button size="sm" variant="ghost" disabled={busy} leftIcon={<Power className="h-3.5 w-3.5" aria-hidden />} onClick={() => void turnOff()}>Turn off</Button>
            </div>
          )}
        </div>

        {/* Why it may not run */}
        {!workspaceOn && (
          <Notice tone="neutral">
            Autopilot is off for this workspace.{" "}
            {data.permissions.admin ? <Link className="font-semibold underline" href="/autopilot">Turn it on in Autopilot</Link> : "An admin can turn it on."}
            {on ? " This campaign's settings are kept." : ""}
          </Notice>
        )}
        {workspaceOn && !runner && (
          <Notice tone="warning">
            {data.server.agentsEnabled
              ? `The agents service has not checked in ${data.server.runnerSeenAt ? `since ${relativeTo(data.server.runnerSeenAt, now)}` : "yet"}: nothing runs until it is back (docker compose service "agents").`
              : "The agents service is off on this server (AGENTS_ENABLED): settings are kept, nothing runs."}
          </Notice>
        )}
        {on && pilot?.attention && workspaceOn && <Notice tone="warning">{pilot.attention}</Notice>}
        {lockedByOther && !data.permissions.admin && <p className="text-sm text-muted">{pilot?.ownerName} runs this autopilot. They or an admin can turn it off.</p>}

        {/* What it did */}
        {on && !editing && (
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat icon={<CalendarClock className="h-4 w-4" aria-hidden />} label="Last search"
              value={runningSearch ? "Running now" : lastSearch ? relativeTo(lastSearch.finishedAt ?? lastSearch.startedAt, now) : "Not yet"}
              hint={runningSearch?.summary ?? lastSearch?.summary ?? "The first search starts within a minute."} />
            <Stat icon={<ShieldCheck className="h-4 w-4" aria-hidden />} label="Waiting for approval" value={String(pilot?.waiting ?? 0)}
              hint={pilot?.waiting ? <Link className="font-semibold text-electric underline" href="/outreach">Review in Outreach</Link> : pilot?.mode === "source" ? "This mode finds candidates only." : "Nothing to review."} />
            <Stat icon={<Send className="h-4 w-4" aria-hidden />} label="Sent by the autopilot" value={String(data.contacts.filter((c) => c.state === "sent").length)}
              hint={pilot?.mode === "auto" ? "From your LinkedIn, at the bridge's pace." : "Approved messages go out from your LinkedIn."} />
          </div>
        )}

        {/* Setup */}
        {showEditor && !lockedByOther && (
          <div className="space-y-4 rounded-2xl border border-line bg-surface p-4">
            <fieldset>
              <legend className="mb-2 text-sm font-semibold text-ink">What should it do?</legend>
              <div className="grid gap-2 md:grid-cols-3">
                {(["source", "review", "auto"] as const).map((mode) => {
                  const disabled = mode === "auto" && Boolean(autoBlocked);
                  const selected = form.mode === mode;
                  return (
                    <label key={mode}
                      className={cn("relative flex cursor-pointer flex-col gap-1 rounded-2xl border p-3 text-sm transition",
                        selected ? "border-electric bg-electric-soft/60 ring-1 ring-electric" : "border-line hover:border-ink/30",
                        disabled && "cursor-not-allowed opacity-60")}>
                      <input type="radio" name={`ap-mode-${campaignId}`} className="sr-only" checked={selected} disabled={disabled}
                        onChange={() => setForm((f) => ({ ...f, mode }))} />
                      <span className="flex items-center gap-2 font-semibold text-ink">{MODE_ICON[mode]} {MODE_COPY[mode].label}
                        {mode === "review" && <Badge tone="electric" size="sm">Recommended</Badge>}</span>
                      <span className="text-xs text-muted">{MODE_COPY[mode].description}</span>
                      {disabled && <span className="text-xs font-medium text-[hsl(32_90%_34%)]">{autoBlocked}</span>}
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="When" htmlFor={`ap-schedule-${campaignId}`}>
                <Select id={`ap-schedule-${campaignId}`} value={form.schedule} onChange={(e) => setForm((f) => ({ ...f, schedule: e.target.value as AutopilotSchedule }))}
                  options={AUTOPILOT_SCHEDULES.map((s) => ({ value: s, label: SCHEDULE_LABEL[s] }))} />
              </Field>
              <Field label="At" htmlFor={`ap-hour-${campaignId}`} hint={`Your time: ${browserTimeZone()}`}>
                <Select id={`ap-hour-${campaignId}`} value={String(form.runHour)} onChange={(e) => setForm((f) => ({ ...f, runHour: Number(e.target.value) }))} options={HOURS} />
              </Field>
              <Field label="Search depth" htmlFor={`ap-depth-${campaignId}`}>
                <Select id={`ap-depth-${campaignId}`} value={String(form.sourceLimit)} onChange={(e) => setForm((f) => ({ ...f, sourceLimit: Number(e.target.value) }))}
                  options={DEPTH_OPTIONS.some((d) => d.value === form.sourceLimit) ? DEPTH_OPTIONS.map((d) => ({ value: String(d.value), label: d.label }))
                    : [...DEPTH_OPTIONS.map((d) => ({ value: String(d.value), label: d.label })), { value: String(form.sourceLimit), label: `${form.sourceLimit} per source` }]} />
              </Field>
              {form.mode !== "source" && (
                <Field label="Contacts" htmlFor={`ap-contacts-${campaignId}`}>
                  <Select id={`ap-contacts-${campaignId}`} value={String(form.contactsPerRun)} onChange={(e) => setForm((f) => ({ ...f, contactsPerRun: Number(e.target.value) }))} options={CONTACTS} />
                </Field>
              )}
              {form.mode !== "source" && (
                <Field label="Minimum match score" htmlFor={`ap-score-${campaignId}`}>
                  <Select id={`ap-score-${campaignId}`} value={String(form.minScore)} onChange={(e) => setForm((f) => ({ ...f, minScore: Number(e.target.value) }))}
                    options={SCORES.some((s) => s.value === String(form.minScore)) ? SCORES : [...SCORES, { value: String(form.minScore), label: `${form.minScore} or more` }]} />
                </Field>
              )}
            </div>
            <p className="text-xs text-muted">
              It uses this campaign&apos;s reviewed brief and search, finds people it has not found before, and picks people looking for a job first, then the best scores.
              {form.mode !== "source" ? " Nobody is picked twice, and nobody already contacted, marked do-not-contact or erased." : ""}
              {" "}Searches use your AI quota.
            </p>

            {form.mode === "auto" && (
              <label className="flex items-start gap-2 rounded-2xl bg-warning-soft px-3 py-2 text-sm text-ink">
                <input type="checkbox" className="mt-1" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                <span>
                  I approve in advance that the autopilot sends, from my LinkedIn account and without asking me, an invitation note or a message
                  written by Claude to the {form.contactsPerRun} best candidate{form.contactsPerRun > 1 ? "s" : ""} (score {form.minScore} or more) after each search,
                  within {data.policy.dailyContactCap} a day. LinkedIn forbids automated messaging and can restrict my account; I accept that risk.
                </span>
              </label>
            )}
            {form.mode === "auto" && typeof data.server.allowlistSize === "number" && (
              <p className="text-xs font-medium text-success">
                Safety net on this server: automatic contacts reach only {data.server.allowlistSize === 0 ? "nobody" : `${data.server.allowlistSize} allowed LinkedIn profile${data.server.allowlistSize === 1 ? "" : "s"}`}; the others wait for approval.
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <Button disabled={busy || !workspaceOn || (form.mode === "auto" && (!consent || Boolean(autoBlocked)))} loading={busy}
                leftIcon={<Sparkles className="h-4 w-4" aria-hidden />} onClick={() => void save()}>
                {on ? "Save changes" : "Turn on autopilot"}
              </Button>
              {editing && <Button variant="ghost" disabled={busy} onClick={() => setEditing(false)}>Cancel</Button>}
              {!workspaceOn && <span className="text-xs text-muted">Available once autopilot is on for the workspace.</span>}
            </div>
          </div>
        )}

        {/* Picks */}
        {data.contacts.length > 0 && !editing && (
          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-ink">Candidates it picked</h3>
            <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line">
              {data.contacts.slice(0, 8).map((c) => (
                <li key={c.candidateId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span className="min-w-0">
                    {onOpenCandidate ? (
                      <button type="button" className="font-medium text-ink underline-offset-2 hover:underline" onClick={() => onOpenCandidate(c.candidateId)}>{candidateName(c.candidateId)}</button>
                    ) : <span className="font-medium text-ink">{candidateName(c.candidateId)}</span>}
                    {c.score !== null && <span className="text-muted"> · {c.score}</span>}
                    {c.reason && <span className="block text-xs text-muted">{c.reason}</span>}
                  </span>
                  <Badge tone={CONTACT_STATE_COPY[c.state]?.tone ?? "neutral"} size="sm">
                    {CONTACT_STATE_COPY[c.state]?.label ?? c.state}{c.kind && (c.state === "queued" || c.state === "sent") ? ` · ${c.kind}` : ""}
                  </Badge>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* History */}
        {data.missions.length > 0 && !editing && (
          <details className="group text-sm">
            <summary className="cursor-pointer select-none text-xs font-semibold text-muted hover:text-ink">Activity ({data.missions.length})</summary>
            <ul className="mt-2 space-y-1 text-xs text-muted">
              {data.missions.map((m) => (
                <li key={m.id} className="flex gap-2">
                  <span className="shrink-0 tabular-nums">{new Date(m.startedAt).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}</span>
                  <span className={cn(m.status === "failed" && "text-danger")}>{missionLine(m)}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </CardBody>
    </Card>
  );
}

function Notice({ tone, children }: { tone: "neutral" | "warning"; children: React.ReactNode }) {
  return (
    <p role={tone === "warning" ? "status" : undefined}
      className={cn("rounded-2xl px-3 py-2 text-sm", tone === "warning" ? "bg-warning-soft text-ink ring-1 ring-inset ring-warning/30" : "bg-ink/[0.04] text-ink-soft")}>
      {children}
    </p>
  );
}

function Stat({ icon, label, value, hint }: { icon: React.ReactNode; label: string; value: string; hint: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-line px-3 py-2.5">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-muted">{icon}{label}</p>
      <p className="mt-0.5 text-lg font-bold tracking-tight text-ink">{value}</p>
      <p className="mt-0.5 line-clamp-2 text-xs text-muted">{hint}</p>
    </div>
  );
}
