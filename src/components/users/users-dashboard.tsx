"use client";

import * as React from "react";
import {
  Check,
  Copy,
  Link2,
  Lock,
  Pencil,
  RefreshCw,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Modal,
  Progress,
  Select,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
  useConfirm,
  useToast,
} from "@/components/ui";
import { formatUsd } from "@/components/costs/cost-dashboard";
import { useRole } from "@/lib/store";
import { can, ROLE_DESCRIPTION, ROLE_LABEL } from "@/lib/rbac";
import { supabaseEnabled } from "@/lib/supabase/config";
import { ROLES, type Role } from "@/lib/types";
import { cn } from "@/lib/utils";
import {
  invitationLink,
  parseQuotaInput,
  type ActivityPeriod,
  type UsersReport,
  type WorkspaceUser,
} from "@/lib/users/model";

/* ---- API ------------------------------------------------------------------ */

async function call<T = Record<string, unknown>>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/admin/users", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string } & T;
  if (!res.ok || data.ok === false) throw new Error(data.error || "The change was not saved.");
  return data;
}

const ROLE_OPTIONS = ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }));
const count = (value: number) => Math.round(value).toLocaleString("en-US");

function dateLabel(iso: string | null): string {
  if (!iso) return "Never";
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/* ---- Page body -------------------------------------------------------------- */

/** Admins: who uses ARIA, what each person's AI costs against their quota,
 *  and what they did (sourcing, LinkedIn). Create users and hand them an
 *  invitation link. Spec: .scratch/users-admin/spec.md. */
export function UsersDashboard() {
  const role = useRole();
  const isAdmin = can(role, "manage_roles");
  const [period, setPeriod] = React.useState<ActivityPeriod>("month");
  const [report, setReport] = React.useState<UsersReport | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [link, setLink] = React.useState<{ user: Pick<WorkspaceUser, "name" | "email">; token: string; expiresAt: string } | null>(null);

  const load = React.useCallback(async (which: ActivityPeriod) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/users?period=${which}`, { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as UsersReport & { ok?: boolean; error?: string };
      if (!res.ok || data.ok === false) throw new Error(data.error || "Users are unavailable right now.");
      setReport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Users are unavailable right now.");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (isAdmin && supabaseEnabled) void load(period);
  }, [isAdmin, load, period]);

  if (!supabaseEnabled) {
    return (
      <EmptyState
        icon={<Users className="h-6 w-6" aria-hidden />}
        title="User accounts need the server"
        description="This copy of ARIA runs in the browser only (demo mode). Start it with Docker to create users, invite them and set AI quotas."
      />
    );
  }
  if (!isAdmin) {
    return (
      <EmptyState
        icon={<Lock className="h-6 w-6" aria-hidden />}
        title="Only admins can manage users"
        description="Ask an admin of this workspace to change your access or your AI quota."
      />
    );
  }

  const reload = () => void load(period);
  const toolbar = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="inline-flex rounded-xl border border-line bg-surface p-0.5" role="group" aria-label="Period">
        {(["month", "all"] as const).map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={period === p}
            onClick={() => setPeriod(p)}
            className={cn(
              "rounded-lg px-3 py-1.5 text-xs font-semibold transition",
              period === p ? "bg-electric-soft text-electric" : "text-muted hover:text-ink",
            )}
          >
            {p === "month" ? "This month" : "All time"}
          </button>
        ))}
      </div>
      <Button variant="outline" size="sm" loading={loading} leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden />} onClick={reload}>
        Refresh
      </Button>
      <Button variant="gradient" size="sm" leftIcon={<UserPlus className="h-4 w-4" aria-hidden />} onClick={() => setCreating(true)}>
        Add a user
      </Button>
    </div>
  );

  return (
    <div className="space-y-5">
      {error ? (
        <EmptyState icon={<Users className="h-6 w-6" aria-hidden />} title="Users are not available" description={error} action={toolbar} />
      ) : !report ? (
        <div className="space-y-4" aria-busy="true">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="skeleton h-24 rounded-3xl" />
            ))}
          </div>
          <div className="skeleton h-72 rounded-3xl" />
        </div>
      ) : (
        <>
          <Totals report={report} />
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
              <div>
                <h2 className="text-base font-bold text-ink">Team</h2>
                <p className="text-xs text-muted">
                  Activity {period === "month" ? "since the 1st of this month (UTC)" : "since tracking began"}. AI quota: per user and per
                  month; a change applies to the next AI call.
                </p>
              </div>
              {toolbar}
            </div>
            <UsersTable
              report={report}
              onChanged={reload}
              onLink={(user, token, expiresAt) => setLink({ user, token, expiresAt })}
            />
          </Card>
        </>
      )}

      <CreateUserModal
        open={creating}
        allowedDomain={report?.allowedDomain ?? null}
        onClose={() => setCreating(false)}
        onCreated={(user, token, expiresAt) => {
          setCreating(false);
          setLink({ user, token, expiresAt });
          reload();
        }}
      />
      <InvitationLinkModal value={link} days={report?.invitationDays ?? 7} onClose={() => setLink(null)} />
    </div>
  );
}

/* ---- Totals ----------------------------------------------------------------- */

function Totals({ report }: { report: UsersReport }) {
  const active = report.users.filter((u) => u.status === "active").length;
  const waiting = report.users.length - active;
  const sum = (pick: (u: WorkspaceUser) => number) => report.users.reduce((total, u) => total + pick(u), 0);
  const tiles = [
    { label: "Users", value: count(report.users.length), hint: waiting ? `${active} active · ${waiting} invited` : `${active} active` },
    { label: "AI spend", value: formatUsd(sum((u) => u.activity.aiUsd)), hint: `${count(sum((u) => u.activity.aiCalls))} calls` },
    {
      label: "Candidates sourced",
      value: count(sum((u) => u.activity.candidatesAdded)),
      hint: `${count(sum((u) => u.activity.sourcingRuns))} runs · ${count(sum((u) => u.activity.profilesRead))} profiles read`,
    },
    {
      label: "LinkedIn outreach",
      value: count(sum((u) => u.activity.invitationsSent + u.activity.messagesSent)),
      hint: `${count(sum((u) => u.activity.invitationsSent))} invitations · ${count(sum((u) => u.activity.messagesSent))} messages`,
    },
  ];
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {tiles.map((tile) => (
        <Card key={tile.label} className="p-5">
          <p className="eyebrow">{tile.label}</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-ink tabular-nums">{tile.value}</p>
          <p className="mt-0.5 text-xs text-muted">{tile.hint}</p>
        </Card>
      ))}
    </div>
  );
}

/* ---- Table ------------------------------------------------------------------ */

function UsersTable({
  report,
  onChanged,
  onLink,
}: {
  report: UsersReport;
  onChanged: () => void;
  onLink: (user: Pick<WorkspaceUser, "name" | "email">, token: string, expiresAt: string) => void;
}) {
  return (
    <Table caption="Users of this workspace, their role, AI quota and activity">
      <THead>
        <TR>
          <TH className="pl-5">User</TH>
          <TH>Role</TH>
          <TH>AI this month / quota</TH>
          <TH className="text-right">Sourced</TH>
          <TH className="text-right">LinkedIn</TH>
          <TH>Last sign-in</TH>
          <TH className="pr-5">
            <span className="sr-only">Actions</span>
          </TH>
        </TR>
      </THead>
      <TBody>
        {report.users.map((user) => (
          <UserRow key={user.id} user={user} onChanged={onChanged} onLink={onLink} />
        ))}
      </TBody>
    </Table>
  );
}

function StatusBadge({ user }: { user: WorkspaceUser }) {
  if (user.status === "invited") {
    return (
      <Badge tone="warning" size="sm">
        Invited · link valid until {dateLabel(user.invitationExpiresAt)}
      </Badge>
    );
  }
  if (user.status === "expired") return <Badge tone="danger" size="sm">Never signed in · link expired</Badge>;
  return null;
}

function UserRow({
  user,
  onChanged,
  onLink,
}: {
  user: WorkspaceUser;
  onChanged: () => void;
  onLink: (user: Pick<WorkspaceUser, "name" | "email">, token: string, expiresAt: string) => void;
}) {
  const { toast } = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = React.useState<"role" | "link" | "cancel" | null>(null);

  async function changeRole(next: Role) {
    if (next === user.role) return;
    if (user.isSelf && user.role === "admin") {
      const ok = await confirm({
        title: `Make yourself ${ROLE_LABEL[next]}?`,
        description: "You will lose access to this page and to the admin settings. Another admin can give it back.",
        confirmLabel: `Become ${ROLE_LABEL[next]}`,
        danger: true,
      });
      if (!ok) return;
    }
    setBusy("role");
    try {
      await call({ action: "role", userId: user.id, role: next });
      toast({ title: `${user.name} is now ${ROLE_LABEL[next]}.`, description: ROLE_DESCRIPTION[next], variant: "success" });
      if (user.isSelf) window.location.reload();
      else onChanged();
    } catch (err) {
      toast({ title: "Role not changed", description: err instanceof Error ? err.message : undefined, variant: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function newLink() {
    setBusy("link");
    try {
      const made = await call<{ token: string; expiresAt: string }>({ action: "invite", userId: user.id });
      onLink(user, made.token, made.expiresAt);
      onChanged();
    } catch (err) {
      toast({ title: "No new link", description: err instanceof Error ? err.message : undefined, variant: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function cancel() {
    const ok = await confirm({
      title: `Cancel ${user.name}'s invitation?`,
      description: `The account ${user.email} was never used: it is deleted and the link stops working.`,
      confirmLabel: "Cancel the invitation",
      danger: true,
    });
    if (!ok) return;
    setBusy("cancel");
    try {
      await call({ action: "cancel", userId: user.id });
      toast({ title: "Invitation cancelled.", variant: "success" });
      onChanged();
    } catch (err) {
      toast({ title: "Invitation not cancelled", description: err instanceof Error ? err.message : undefined, variant: "error" });
      setBusy(null);
    }
  }

  const a = user.activity;
  return (
    <TR>
      <TD className="pl-5">
        <div className="min-w-[200px]">
          <p className="flex flex-wrap items-center gap-1.5 font-semibold text-ink">
            {user.name}
            {user.isSelf && <Badge tone="electric" size="sm">You</Badge>}
          </p>
          <p className="text-xs text-muted">{user.email}</p>
          <div className="mt-1 flex flex-wrap gap-1">
            <StatusBadge user={user} />
            {user.status === "active" && (
              <Badge tone={user.linkedinPaired ? "success" : "neutral"} size="sm">
                {user.linkedinPaired ? "Extension connected" : "Extension not connected"}
              </Badge>
            )}
          </div>
        </div>
      </TD>
      <TD>
        <div className="w-32">
          <Select
            aria-label={`Role of ${user.name}`}
            value={user.role}
            disabled={busy !== null}
            options={ROLE_OPTIONS}
            onChange={(e) => void changeRole(e.target.value as Role)}
            className="h-9 text-sm"
          />
        </div>
      </TD>
      <TD>
        <QuotaCell user={user} onChanged={onChanged} />
      </TD>
      <TD className="text-right tabular-nums">
        <p className="font-semibold text-ink">{count(a.candidatesAdded)}</p>
        <p className="whitespace-nowrap text-xs text-muted">
          {count(a.sourcingRuns)} run{a.sourcingRuns === 1 ? "" : "s"} · {count(a.profilesRead)} read
        </p>
      </TD>
      <TD className="text-right tabular-nums">
        <p className="font-semibold text-ink">{count(a.invitationsSent + a.messagesSent)}</p>
        <p className="whitespace-nowrap text-xs text-muted">
          {count(a.invitationsSent)} inv. · {count(a.messagesSent)} msg.
        </p>
      </TD>
      <TD className="whitespace-nowrap text-xs text-muted">{dateLabel(user.lastSignInAt)}</TD>
      <TD className="pr-5">
        {user.status !== "active" && (
          <div className="flex justify-end gap-1">
            <Button
              variant="outline"
              size="sm"
              loading={busy === "link"}
              disabled={busy !== null}
              leftIcon={<Link2 className="h-3.5 w-3.5" aria-hidden />}
              onClick={() => void newLink()}
            >
              New link
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Cancel ${user.name}'s invitation`}
              title="Cancel the invitation"
              loading={busy === "cancel"}
              disabled={busy !== null || user.isSelf}
              onClick={() => void cancel()}
            >
              <Trash2 className="h-4 w-4" aria-hidden />
            </Button>
          </div>
        )}
      </TD>
    </TR>
  );
}

/* ---- Quota ------------------------------------------------------------------ */

function QuotaCell({ user, onChanged }: { user: WorkspaceUser; onChanged: () => void }) {
  const { toast } = useToast();
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState("");
  const [problem, setProblem] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const inputId = React.useId();

  const spent = user.monthAiUsd;
  const quota = user.quotaUsd;
  const ratio = quota === null ? 0 : quota === 0 ? 1 : Math.min(1, spent / quota);
  const tone = quota === null ? "electric" : ratio >= 1 ? "danger" : ratio >= 0.8 ? "warning" : "success";

  function start() {
    setDraft(quota === null ? "" : String(quota));
    setProblem(null);
    setEditing(true);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseQuotaInput(draft);
    if (!parsed.ok) {
      setProblem(parsed.error);
      return;
    }
    setSaving(true);
    try {
      await call({ action: "quota", userId: user.id, quotaUsd: parsed.value });
      toast({
        title: parsed.value === null ? `${user.name}: no personal AI limit.` : `${user.name}: $${parsed.value.toFixed(2)} a month.`,
        description: "Applies to their next AI call.",
        variant: "success",
      });
      setEditing(false);
      onChanged();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Not saved.");
    } finally {
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <form onSubmit={save} className="w-56">
        <label htmlFor={inputId} className="sr-only">
          Monthly AI quota of {user.name}, in dollars
        </label>
        <div className="flex items-center gap-1">
          <span className="text-sm text-muted">$</span>
          <Input
            id={inputId}
            autoFocus
            inputMode="decimal"
            placeholder="No limit"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setEditing(false);
            }}
            className="h-9 w-24 text-sm"
            aria-invalid={problem ? true : undefined}
          />
          <Button type="submit" size="icon" variant="primary" loading={saving} aria-label="Save the quota">
            <Check className="h-4 w-4" aria-hidden />
          </Button>
          <Button type="button" size="icon" variant="ghost" aria-label="Keep the quota" onClick={() => setEditing(false)}>
            <X className="h-4 w-4" aria-hidden />
          </Button>
        </div>
        <p className={cn("mt-1 text-[0.6875rem]", problem ? "text-danger" : "text-muted")}>
          {problem ?? "Per month. Empty = no personal limit."}
        </p>
      </form>
    );
  }

  return (
    <div className="w-56">
      <div className="flex items-baseline justify-between gap-2">
        <p className="tabular-nums text-sm">
          <span className="font-semibold text-ink">{formatUsd(spent)}</span>
          <span className="text-muted"> / {quota === null ? "no limit" : `$${quota.toFixed(2)}`}</span>
        </p>
        <button
          type="button"
          onClick={start}
          className="inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 text-xs font-semibold text-electric hover:bg-electric-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric"
          aria-label={`Change the AI quota of ${user.name}`}
        >
          <Pencil className="h-3 w-3" aria-hidden /> Edit
        </button>
      </div>
      {quota !== null && (
        <Progress value={ratio * 100} tone={tone} className="mt-1.5" aria-label={`${Math.round(ratio * 100)}% of the quota used`} />
      )}
      {quota !== null && ratio >= 1 && <p className="mt-1 text-[0.6875rem] font-semibold text-danger">Quota used up: AI calls refused</p>}
    </div>
  );
}

/* ---- Create a user ---------------------------------------------------------- */

const DEFAULT_QUOTA = "10";

function CreateUserModal({
  open,
  allowedDomain,
  onClose,
  onCreated,
}: {
  open: boolean;
  allowedDomain: string | null;
  onClose: () => void;
  onCreated: (user: Pick<WorkspaceUser, "name" | "email">, token: string, expiresAt: string) => void;
}) {
  const [email, setEmail] = React.useState("");
  const [name, setName] = React.useState("");
  const [role, setRole] = React.useState<Role>("member");
  const [quota, setQuota] = React.useState(DEFAULT_QUOTA);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setEmail("");
    setName("");
    setRole("member");
    setQuota(DEFAULT_QUOTA);
    setProblem(null);
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const address = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setProblem("Enter the person's email address.");
      return;
    }
    if (allowedDomain && !address.endsWith(`@${allowedDomain}`)) {
      setProblem(`Only @${allowedDomain} addresses can sign in to this ARIA.`);
      return;
    }
    const parsed = parseQuotaInput(quota);
    if (!parsed.ok) {
      setProblem(parsed.error);
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      const made = await call<{ token: string; expiresAt: string }>({
        action: "create",
        email: address,
        name: name.trim(),
        role,
        quotaUsd: parsed.value,
      });
      onCreated({ name: name.trim() || address.split("@")[0], email: address }, made.token, made.expiresAt);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "The user was not created.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add a user"
      description="ARIA creates the account and gives you an invitation link. The person opens it, chooses a password and signs in."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="create-user-form" variant="gradient" loading={saving} leftIcon={<UserPlus className="h-4 w-4" aria-hidden />}>
            Create and get the link
          </Button>
        </>
      }
    >
      <form id="create-user-form" onSubmit={submit} className="space-y-4" noValidate>
        <Field label="Email" htmlFor="new-user-email" hint={allowedDomain ? `An @${allowedDomain} address.` : undefined}>
          <Input id="new-user-email" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </Field>
        <Field label="Name" htmlFor="new-user-name" hint="Shown in ARIA. Optional.">
          <Input id="new-user-name" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Role" htmlFor="new-user-role" hint={ROLE_DESCRIPTION[role]}>
            <Select id="new-user-role" value={role} options={ROLE_OPTIONS} onChange={(e) => setRole(e.target.value as Role)} />
          </Field>
          <Field label="Monthly AI quota ($)" htmlFor="new-user-quota" hint="Empty = no personal limit. You can change it at any time.">
            <Input id="new-user-quota" inputMode="decimal" placeholder="No limit" value={quota} onChange={(e) => setQuota(e.target.value)} />
          </Field>
        </div>
        {problem && (
          <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger">
            {problem}
          </p>
        )}
      </form>
    </Modal>
  );
}

/* ---- The invitation link (shown once) ---------------------------------------- */

function InvitationLinkModal({
  value,
  days,
  onClose,
}: {
  value: { user: Pick<WorkspaceUser, "name" | "email">; token: string; expiresAt: string } | null;
  days: number;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const url = value ? invitationLink(window.location.origin, value.token) : "";
  const message = value
    ? [
        `Hello ${value.user.name},`,
        "",
        "You are invited to ARIA, our sourcing assistant. Open this link to choose your password and sign in:",
        url,
        "",
        `The link works once and expires on ${dateLabel(value.expiresAt)}. Use Google Chrome: ARIA's LinkedIn extension runs there.`,
      ].join("\n")
    : "";

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast({ title: `${what} copied.`, variant: "success" });
    } catch {
      toast({ title: "Copy blocked by the browser", description: "Select the text and copy it by hand.", variant: "warning" });
    }
  }

  return (
    <Modal
      open={value !== null}
      onClose={onClose}
      title="Invitation link"
      description={value ? `For ${value.user.name} (${value.user.email}). Shown once: copy it now. It works once, for ${days} days.` : undefined}
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      {value && (
        <div className="space-y-4">
          <div className="flex gap-2">
            <input
              readOnly
              value={url}
              onFocus={(e) => e.currentTarget.select()}
              aria-label="Invitation link"
              className="h-10 min-w-0 flex-1 rounded-xl border border-line bg-ink/[0.03] px-3 font-mono text-xs text-ink"
            />
            <Button variant="gradient" leftIcon={<Copy className="h-4 w-4" aria-hidden />} onClick={() => void copy(url, "Link")}>
              Copy link
            </Button>
          </div>
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <p className="text-sm font-semibold text-ink">Or a ready-to-send message</p>
              <Button variant="outline" size="sm" leftIcon={<Copy className="h-3.5 w-3.5" aria-hidden />} onClick={() => void copy(message, "Message")}>
                Copy message
              </Button>
            </div>
            <pre className="whitespace-pre-wrap rounded-xl border border-line bg-surface p-3 text-xs leading-relaxed text-ink-soft">{message}</pre>
          </div>
          <p className="text-xs text-muted">
            Sending it by email from ARIA comes later. Lost the link? Use <b>New link</b> on the user&apos;s row: the old one stops working.
          </p>
        </div>
      )}
    </Modal>
  );
}
