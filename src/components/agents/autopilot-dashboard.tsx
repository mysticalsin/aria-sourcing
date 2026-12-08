"use client";

import * as React from "react";
import Link from "next/link";
import { Bot, CheckCircle2, Lock, Play, Power, RefreshCw, Send, ShieldCheck, Sparkles, UserSearch } from "lucide-react";
import { Badge, Button, Card, EmptyState, Select, Switch, useConfirm, useToast } from "@/components/ui";
import { useCampaigns, useCandidates, useRole, useSettings } from "@/lib/store";
import { can } from "@/lib/rbac";
import { supabaseEnabled } from "@/lib/supabase/config";
import { applyConfidentiality, hasOutreachPurpose } from "@/lib/confidential";
import { campaignAllowsLiveSourcing } from "@/lib/sourcing/campaign-lifecycle";
import { cn } from "@/lib/utils";
import {
  CONTACT_STATE_COPY,
  DAILY_CONTACT_CAP_MAX,
  MODE_COPY,
  autopilotStatus,
  nextScheduledRun,
  relativeTo,
  runnerOk,
  scheduleSummary,
  weekStats,
  type AutopilotServerState,
  type AutopilotView,
  type ContactView,
  type MissionView,
  type WorkspacePolicy,
} from "@/lib/agents/autopilot-model";
import { missionLine, postAutopilot } from "./campaign-autopilot-card";

/* The Autopilot page: every campaign's autopilot at a glance, what they did
   this week, and (admins) the workspace switch. Server: /api/agent/overview.
   Spec: .scratch/autopilot-product/spec.md. */

interface Overview {
  ok: boolean;
  error?: string;
  server: AutopilotServerState;
  policy: WorkspacePolicy;
  autopilots: AutopilotView[];
  missions: MissionView[];
  contacts: ContactView[];
  viewer: { linkedinConnected: boolean; delegationActive: boolean };
  permissions: { admin: boolean; source: boolean };
}

const CAPS = [3, 5, 10, 15, 20, 30, DAILY_CONTACT_CAP_MAX];

export function AutopilotDashboard() {
  const role = useRole();
  const { toast } = useToast();
  const confirm = useConfirm();
  const campaigns = useCampaigns();
  const candidates = useCandidates();
  const settings = useSettings();
  const [data, setData] = React.useState<Overview | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [now, setNow] = React.useState(() => new Date());

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/agent/overview", { cache: "no-store" });
      const body = (await res.json().catch(() => ({ ok: false }))) as Overview;
      if (!res.ok || !body.ok) throw new Error(body.error || "Autopilot is unavailable right now.");
      setData(body);
      setError(null);
      setNow(new Date());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Autopilot is unavailable right now.");
    } finally {
      setLoading(false);
    }
  }, []);

  const allowed = supabaseEnabled && can(role, "outreach");
  React.useEffect(() => {
    if (!allowed) return;
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [allowed, load]);

  if (!supabaseEnabled) {
    return <EmptyState icon={<Bot className="h-6 w-6" aria-hidden />} title="Autopilot needs the server"
      description="This copy of ARIA runs in the browser only (demo mode). Start it with Docker to let the autopilot work on your campaigns." />;
  }
  if (!can(role, "outreach")) {
    return <EmptyState icon={<Lock className="h-6 w-6" aria-hidden />} title="Autopilot is for recruiters"
      description="Your role cannot source or contact candidates. Ask an admin for access." />;
  }
  if (error && !data) {
    return <EmptyState icon={<Bot className="h-6 w-6" aria-hidden />} title="Autopilot is not available" description={error}
      action={<Button variant="outline" size="sm" loading={loading} leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden />} onClick={() => void load()}>Try again</Button>} />;
  }
  if (!data) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="skeleton h-24 rounded-3xl" />)}</div>
        <div className="skeleton h-72 rounded-3xl" />
      </div>
    );
  }

  const campaignName = (id: string) => campaigns.find((c) => c.id === id)?.title ?? "Deleted campaign";
  const candidateName = (id: string) => {
    const found = candidates.find((c) => c.id === id);
    return found ? applyConfidentiality(found, { confidentialityMode: Boolean(settings.confidentialityMode), reveal: hasOutreachPurpose(found.stage) }).name : "Candidate";
  };
  const runner = runnerOk(data.server, now);
  const stats = weekStats(data.missions, data.contacts, now);
  const on = data.autopilots.filter((a) => a.enabled);
  const sorted = [...data.autopilots].sort((a, b) => Number(b.enabled) - Number(a.enabled) || Number(b.mine) - Number(a.mine) || campaignName(a.campaignId).localeCompare(campaignName(b.campaignId)));
  const without = campaigns.filter((c) => campaignAllowsLiveSourcing(c.status) && !data.autopilots.some((a) => a.campaignId === c.id && a.enabled));

  async function savePolicy(next: WorkspacePolicy) {
    if (!data) return;
    const turningOff = (data.policy.autopilotEnabled && !next.autopilotEnabled) || (data.policy.autoSendAllowed && !next.autoSendAllowed);
    if (turningOff) {
      const yes = await confirm({
        title: !next.autopilotEnabled ? "Pause every autopilot?" : "Stop automatic sending?",
        description: !next.autopilotEnabled
          ? `${on.length} autopilot${on.length === 1 ? "" : "s"} stop: running searches end, and LinkedIn messages they queued that have not left go back to the approval queue. Their settings are kept for when you turn it back on.`
          : "Autopilots in automatic mode will prepare messages for approval instead. LinkedIn messages they queued that have not left go back to the approval queue.",
        confirmLabel: !next.autopilotEnabled ? "Pause autopilots" : "Stop automatic sending",
        danger: true,
      });
      if (!yes) return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/agent/overview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "policy", ...next }) });
      const out = (await res.json().catch(() => ({ ok: false }))) as { ok: boolean; error?: string; cancelled?: number; stoppedSearches?: number };
      if (!res.ok || !out.ok) throw new Error(out.error || "Not saved.");
      const parts = [
        out.stoppedSearches ? `${out.stoppedSearches} search${out.stoppedSearches === 1 ? "" : "es"} stopped` : "",
        out.cancelled ? `${out.cancelled} LinkedIn send${out.cancelled === 1 ? "" : "s"} back to approval` : "",
      ].filter(Boolean);
      toast({ title: next.autopilotEnabled ? "Autopilot settings saved" : "Autopilots paused", description: parts.join(" · ") || undefined, variant: "success" });
      await load();
    } catch (err) {
      toast({ title: "Not saved", description: err instanceof Error ? err.message : "Not saved.", variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function act(campaignId: string, action: "run-now" | "disable") {
    if (action === "disable") {
      const yes = await confirm({ title: `Turn off the autopilot of "${campaignName(campaignId)}"?`,
        description: "Its search stops, picks not drafted yet are released, and LinkedIn messages it queued that have not left go back to the approval queue.",
        confirmLabel: "Turn off", danger: true });
      if (!yes) return;
    }
    setBusy(true);
    try {
      const out = await postAutopilot({ action, campaignId });
      if (!out.ok) toast({ title: "Not saved", description: out.error, variant: "error" });
      else toast({ title: action === "run-now" ? "Search queued: it starts within a minute" : "Autopilot off", variant: "success" });
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    const yes = await confirm({ title: "Stop all agents acting for you?",
      description: "Every autopilot you run is turned off, its search stops, and LinkedIn messages queued from your account that have not left go back to the approval queue.",
      confirmLabel: "Stop them all", danger: true });
    if (!yes) return;
    setBusy(true);
    try {
      const out = await postAutopilot({ action: "revoke" });
      if (!out.ok) toast({ title: "Not saved", description: out.error, variant: "error" });
      else toast({ title: "Agents stopped", description: "Turn an autopilot on again to resume.", variant: "success" });
      await load();
    } finally {
      setBusy(false);
    }
  }

  const activity = [
    ...data.missions.filter((m) => m.status !== "running").map((m) => ({ at: m.finishedAt ?? m.startedAt, key: `m-${m.id}`, campaignId: m.campaignId,
      text: missionLine(m), tone: m.status === "failed" ? "danger" as const : m.kind === "source" ? "electric" as const : "neutral" as const, icon: m.kind === "source" ? <UserSearch className="h-3.5 w-3.5" aria-hidden /> : <Sparkles className="h-3.5 w-3.5" aria-hidden /> })),
    ...data.contacts.filter((c) => c.state !== "selected").map((c) => ({ at: c.updatedAt, key: `c-${c.campaignId}-${c.candidateId}`, campaignId: c.campaignId,
      text: `${candidateName(c.candidateId)}: ${CONTACT_STATE_COPY[c.state]?.label ?? c.state}${c.reason ? `. ${c.reason}` : ""}`, tone: CONTACT_STATE_COPY[c.state]?.tone ?? "neutral",
      icon: c.state === "sent" ? <Send className="h-3.5 w-3.5" aria-hidden /> : <ShieldCheck className="h-3.5 w-3.5" aria-hidden /> })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 15);

  return (
    <div className="space-y-5">
      {/* Workspace switch */}
      {data.permissions.admin ? (
        <Card className="p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 max-w-2xl">
              <p className="eyebrow">Admin · whole workspace</p>
              <h2 className="mt-1 text-base font-bold text-ink">Autopilot for the workspace</h2>
              <p className="mt-0.5 text-sm text-muted">On, recruiters can turn on an autopilot per campaign. Off, every autopilot pauses at once: searches stop, unsent automatic LinkedIn messages go back to approval. Settings are kept.</p>
            </div>
            <Switch checked={data.policy.autopilotEnabled} disabled={busy} label="Autopilot for the workspace"
              onCheckedChange={(v) => void savePolicy({ ...data.policy, autopilotEnabled: v })} />
          </div>
          <div className={cn("mt-4 grid gap-4 border-t border-line pt-4 md:grid-cols-2", !data.policy.autopilotEnabled && "opacity-60")}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-ink">Allow automatic LinkedIn sending</p>
                <p className="text-xs text-muted">Off, autopilots prepare messages and a person approves each one. On, an owner can let theirs send from their own LinkedIn without a click (LinkedIn forbids automation: their account is at risk).</p>
              </div>
              <Switch checked={data.policy.autoSendAllowed} disabled={busy || !data.policy.autopilotEnabled} label="Allow automatic LinkedIn sending"
                onCheckedChange={(v) => void savePolicy({ ...data.policy, autoSendAllowed: v })} />
            </div>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-ink">Automatic contacts per person per day</p>
                <p className="text-xs text-muted">All campaigns together; the LinkedIn bridge&apos;s own caps still apply.</p>
              </div>
              <div className="w-36 shrink-0">
                <Select aria-label="Automatic contacts per person per day" value={String(data.policy.dailyContactCap)} disabled={busy || !data.policy.autopilotEnabled || !data.policy.autoSendAllowed}
                  onChange={(e) => void savePolicy({ ...data.policy, dailyContactCap: Number(e.target.value) })}
                  options={[...new Set([...CAPS, data.policy.dailyContactCap])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: `${n} a day` }))} />
              </div>
            </div>
          </div>
          <ServerLine server={data.server} runner={runner} now={now} />
        </Card>
      ) : !data.policy.autopilotEnabled ? (
        <Card className="flex items-center gap-3 p-5 text-sm text-ink-soft">
          <Lock className="h-5 w-5 shrink-0 text-muted" aria-hidden />
          Autopilot is off for this workspace. An admin can turn it on here.
        </Card>
      ) : !runner ? (
        <Card className="p-5"><ServerLine server={data.server} runner={runner} now={now} /></Card>
      ) : null}

      {/* This week */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Autopilots on" value={String(on.length)} hint={on.length ? `${on.filter((a) => a.mine).length} yours` : "Turn one on from a campaign"} />
        <Tile label="New candidates" value={String(stats.found)} hint="Found by autopilots, last 7 days" />
        <Tile label="Waiting for approval" value={String(stats.waiting)}
          hint={stats.waiting ? <Link className="font-semibold text-electric underline" href="/outreach">Review in Outreach</Link> : "Nothing to review"} />
        <Tile label="Sent" value={String(stats.sent)} hint="Messages and invitations, last 7 days" />
      </div>

      {/* Campaigns */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-3 px-5 pb-3 pt-4">
          <div>
            <h2 className="text-base font-bold text-ink">Campaign autopilots</h2>
            <p className="text-xs text-muted">Each runs on its own schedule from the owner&apos;s account. Set one up from its campaign page.</p>
          </div>
          <Button variant="outline" size="icon" aria-label="Refresh" title="Refresh" loading={loading} onClick={() => void load()} leftIcon={<RefreshCw className="h-4 w-4" aria-hidden />} />
        </div>
        {sorted.length === 0 ? (
          <div className="px-5 pb-5">
            <EmptyState icon={<Bot className="h-6 w-6" aria-hidden />} title="No autopilot yet"
              description={data.policy.autopilotEnabled ? "Open a campaign in Sourcing or Outreach and turn on its autopilot: it searches every morning and prepares the first messages." : "Once an admin turns Autopilot on, recruiters set one up from each campaign page."} />
          </div>
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {sorted.map((a) => {
              const status = autopilotStatus({ enabled: a.enabled, workspaceOn: data.policy.autopilotEnabled, runnerOk: runner, working: a.working, attention: a.attention });
              const next = a.enabled ? nextScheduledRun(a, now) : null;
              const last = data.missions.find((m) => m.campaignId === a.campaignId && m.kind === "source" && m.status !== "running");
              const manage = a.mine || data.permissions.admin;
              return (
                <li key={a.campaignId} className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={`/campaigns/${encodeURIComponent(a.campaignId)}#campaign-autopilot`} className="font-semibold text-ink hover:underline">{campaignName(a.campaignId)}</Link>
                      <Badge tone={status.tone} dot size="sm">{status.label}</Badge>
                    </div>
                    <p className="text-xs text-muted">
                      {MODE_COPY[a.mode].short} · {scheduleSummary(a)}{next && data.policy.autopilotEnabled ? ` · next ${relativeTo(next.toISOString(), now)}` : ""} · {a.mine ? "yours" : `run by ${a.ownerName}`}
                    </p>
                    {a.attention && a.enabled && <p className="text-xs font-medium text-[hsl(32_90%_34%)]">{a.attention}</p>}
                    <p className="text-xs text-ink-soft">
                      {last ? `${relativeTo(last.finishedAt ?? last.startedAt, now)}: ${last.summary ?? last.status}` : "No search yet."}
                      {a.waiting ? <> · <Link className="font-semibold text-electric underline" href="/outreach">{a.waiting} waiting for approval</Link></> : null}
                    </p>
                  </div>
                  {a.enabled && manage && (
                    <div className="flex shrink-0 gap-2">
                      <Button size="sm" variant="outline" disabled={busy || !data.policy.autopilotEnabled} leftIcon={<Play className="h-3.5 w-3.5" aria-hidden />} onClick={() => void act(a.campaignId, "run-now")}>Run now</Button>
                      <Button size="sm" variant="ghost" disabled={busy} leftIcon={<Power className="h-3.5 w-3.5" aria-hidden />} onClick={() => void act(a.campaignId, "disable")}>Turn off</Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {data.policy.autopilotEnabled && data.permissions.source && without.length > 0 && (
          <div className="border-t border-line bg-ink/[0.02] px-5 py-3">
            <p className="text-xs font-semibold text-muted">Active campaigns without an autopilot</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {without.slice(0, 8).map((c) => (
                <Link key={c.id} href={`/campaigns/${encodeURIComponent(c.id)}#campaign-autopilot`}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink hover:border-electric hover:text-electric">
                  <Sparkles className="h-3.5 w-3.5" aria-hidden /> {c.title}
                </Link>
              ))}
            </div>
          </div>
        )}
      </Card>

      {/* Recent activity */}
      {activity.length > 0 && (
        <Card className="p-5">
          <h2 className="text-base font-bold text-ink">Recent activity</h2>
          <ul className="mt-3 space-y-2">
            {activity.map((item) => (
              <li key={item.key} className="flex items-start gap-3 text-sm">
                <span className={cn("mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-lg",
                  item.tone === "success" ? "bg-success-soft text-success" : item.tone === "danger" ? "bg-danger-soft text-danger" : item.tone === "warning" ? "bg-warning-soft text-[hsl(32_90%_34%)]" : item.tone === "electric" ? "bg-electric-soft text-electric" : "bg-ink/[0.06] text-ink-soft")}>
                  {item.icon}
                </span>
                <span className="min-w-0">
                  <span className="text-ink">{item.text}</span>
                  <span className="block text-xs text-muted">{campaignName(item.campaignId)} · {relativeTo(item.at, now)}</span>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {data.viewer.delegationActive && (
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void revoke()}>Stop all agents acting for me</Button>
        </div>
      )}
    </div>
  );
}

function ServerLine({ server, runner, now }: { server: AutopilotServerState; runner: boolean; now: Date }) {
  const items = [
    {
      ok: runner,
      text: runner
        ? `Agents service running (checked in ${relativeTo(server.runnerSeenAt, now)})`
        : server.agentsEnabled
          ? `Agents service not checking in${server.runnerSeenAt ? ` since ${relativeTo(server.runnerSeenAt, now)}` : ""}: start the "agents" service`
          : "Agents service off on this server (AGENTS_ENABLED)",
    },
    { ok: server.bridgeEnabled, text: server.bridgeEnabled ? "LinkedIn bridge on" : "LinkedIn bridge off: no LinkedIn sending" },
    ...(typeof server.allowlistSize === "number" ? [{ ok: true, text: `Safety net: automatic contacts limited to ${server.allowlistSize} allowed profile${server.allowlistSize === 1 ? "" : "s"}` }] : []),
  ];
  return (
    <ul className="mt-4 flex flex-wrap gap-x-5 gap-y-1 border-t border-line pt-3 text-xs">
      {items.map((item) => (
        <li key={item.text} className={cn("flex items-center gap-1.5", item.ok ? "text-ink-soft" : "font-semibold text-[hsl(32_90%_34%)]")}>
          {item.ok ? <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden /> : <Power className="h-3.5 w-3.5" aria-hidden />}
          {item.text}
        </li>
      ))}
    </ul>
  );
}

function Tile({ label, value, hint }: { label: string; value: string; hint: React.ReactNode }) {
  return (
    <Card className="p-5">
      <p className="eyebrow">{label}</p>
      <p className="mt-1 text-2xl font-bold tracking-tight text-ink tabular-nums">{value}</p>
      <p className="mt-0.5 text-xs text-muted">{hint}</p>
    </Card>
  );
}
