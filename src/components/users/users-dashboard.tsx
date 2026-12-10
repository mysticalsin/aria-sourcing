"use client";

import * as React from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  Copy,
  Link2,
  Lock,
  Pencil,
  Plug,
  RefreshCw,
  Search,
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
  useConfirm,
  useToast,
} from "@/components/ui";
import { formatUsd } from "@/components/costs/cost-dashboard";
import { UserAvatar } from "@/components/account/user-avatar";
import { useRole } from "@/lib/store";
import { can, ROLE_DESCRIPTION, ROLE_LABEL } from "@/lib/rbac";
import { supabaseEnabled } from "@/lib/supabase/config";
import { ROLES, type Role } from "@/lib/types";
import { cn } from "@/lib/utils";
import {
  DEFAULT_DIRECTION,
  expiresIn,
  filterCounts,
  invitationLink,
  invitationOrigin,
  isLoopbackOrigin,
  isSoleAdmin,
  parseQuotaInput,
  quotaMeter,
  relativeTime,
  visibleUsers,
  type ActivityPeriod,
  type SortDirection,
  type UserFilter,
  type UserSortKey,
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

type LinkTarget = { user: Pick<WorkspaceUser, "name" | "email">; token: string; expiresAt: string };

const ROLE_OPTIONS = ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }));
const count = (value: number) => Math.round(value).toLocaleString("en-US");
const plural = (n: number, word: string) => `${count(n)} ${word}${Math.round(n) === 1 ? "" : "s"}`;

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
  const [link, setLink] = React.useState<LinkTarget | null>(null);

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

  return (
    <div className="space-y-5">
      {error && !report ? (
        <EmptyState
          icon={<Users className="h-6 w-6" aria-hidden />}
          title="Users are not available"
          description={error}
          action={
            <Button variant="outline" size="sm" loading={loading} leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden />} onClick={reload}>
              Try again
            </Button>
          }
        />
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
          <TeamCard
            report={report}
            period={period}
            loading={loading}
            error={error}
            onPeriod={setPeriod}
            onReload={reload}
            onAdd={() => setCreating(true)}
            onLink={setLink}
          />
        </>
      )}

      <CreateUserModal
        open={creating}
        allowedDomain={report?.allowedDomain ?? null}
        onClose={() => setCreating(false)}
        onCreated={(target) => {
          setCreating(false);
          setLink(target);
          reload();
        }}
      />
      <InvitationLinkModal value={link} days={report?.invitationDays ?? 7} onClose={() => setLink(null)} />
    </div>
  );
}

/* ---- Totals ----------------------------------------------------------------- */

function Totals({ report }: { report: UsersReport }) {
  const counts = filterCounts(report.users);
  const sum = (pick: (u: WorkspaceUser) => number) => report.users.reduce((total, u) => total + pick(u), 0);
  const tiles = [
    { label: "Users", value: count(counts.all), hint: counts.invited ? `${counts.active} active · ${counts.invited} not signed in yet` : `${counts.active} active` },
    { label: "AI spend", value: formatUsd(sum((u) => u.activity.aiUsd)), hint: plural(sum((u) => u.activity.aiCalls), "call") },
    {
      label: "Candidates sourced",
      value: count(sum((u) => u.activity.candidatesAdded)),
      hint: `${plural(sum((u) => u.activity.sourcingRuns), "run")} · ${plural(sum((u) => u.activity.profilesRead), "profile")} read`,
    },
    {
      label: "LinkedIn outreach",
      value: count(sum((u) => u.activity.invitationsSent + u.activity.messagesSent)),
      hint: `${plural(sum((u) => u.activity.invitationsSent), "invitation")} · ${plural(sum((u) => u.activity.messagesSent), "message")}`,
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

/* ---- Team card: toolbar, table (desktop), cards (phone) ---------------------- */

const FILTERS: { id: UserFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "invited", label: "Not signed in yet" },
];

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { id: T; label: React.ReactNode }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="inline-flex rounded-xl border border-line bg-surface p-0.5" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric",
            value === option.id ? "bg-electric-soft text-electric" : "text-muted hover:text-ink",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function TeamCard({
  report,
  period,
  loading,
  error,
  onPeriod,
  onReload,
  onAdd,
  onLink,
}: {
  report: UsersReport;
  period: ActivityPeriod;
  loading: boolean;
  error: string | null;
  onPeriod: (period: ActivityPeriod) => void;
  onReload: () => void;
  onAdd: () => void;
  onLink: (target: LinkTarget) => void;
}) {
  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState<UserFilter>("all");
  const [sort, setSort] = React.useState<{ key: UserSortKey; direction: SortDirection }>({ key: "name", direction: "asc" });
  // "3 h ago" is counted from the last load, not re-rendered every second.
  const now = React.useMemo(() => (report ? new Date() : new Date(0)), [report]);
  const counts = filterCounts(report.users);
  const rows = visibleUsers(report.users, { query, filter, sort: sort.key, direction: sort.direction });
  const narrowed = query.trim() !== "" || filter !== "all";
  const onlyMe = report.users.length === 1 && report.users[0].isSelf;

  const sortBy = (key: UserSortKey) =>
    setSort((current) =>
      current.key === key
        ? { key, direction: current.direction === "asc" ? "desc" : "asc" }
        : { key, direction: DEFAULT_DIRECTION[key] },
    );
  const clear = () => {
    setQuery("");
    setFilter("all");
  };
  const rowProps = { users: report.users, now, onChanged: onReload, onLink };

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 px-5 pb-3 pt-4">
        <div className="min-w-0">
          <h2 className="text-base font-bold text-ink">Team</h2>
          <p className="text-xs text-muted">
            Activity {period === "month" ? "since the 1st of this month (UTC)" : "since tracking began"}. The AI quota is monthly; a change
            applies to the person&apos;s next AI call.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            label="Period"
            value={period}
            onChange={onPeriod}
            options={[
              { id: "month", label: "This month" },
              { id: "all", label: "All time" },
            ]}
          />
          <Button
            variant="outline"
            size="icon"
            aria-label="Refresh"
            title="Refresh"
            loading={loading}
            onClick={onReload}
            leftIcon={<RefreshCw className="h-4 w-4" aria-hidden />}
          />
          <Button variant="gradient" size="sm" leftIcon={<UserPlus className="h-4 w-4" aria-hidden />} onClick={onAdd}>
            Add a user
          </Button>
        </div>
      </div>

      {!onlyMe && (
        <div className="flex flex-wrap items-center gap-2 border-y border-line bg-ink/[0.015] px-5 py-2.5">
          <div className="relative w-full sm:w-64">
            {/* z-10: the field's backdrop blur paints it above an earlier positioned sibling. */}
            <Search className="pointer-events-none absolute left-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search a name or an email"
              aria-label="Search users"
              className="h-9 rounded-xl pl-9 text-sm"
            />
          </div>
          <Segmented
            label="Show"
            value={filter}
            onChange={setFilter}
            options={FILTERS.map((f) => ({
              id: f.id,
              label: (
                <>
                  {f.label}
                  <span className="rounded-full bg-ink/[0.06] px-1.5 text-[0.625rem] tabular-nums text-ink-soft">{counts[f.id]}</span>
                </>
              ),
            }))}
          />
          {error && <span className="text-xs text-danger" role="alert">{error}</span>}
        </div>
      )}

      {rows.length === 0 ? (
        <div className="px-5 py-10 text-center text-sm text-muted">
          No user matches{query.trim() ? ` “${query.trim()}”` : " this filter"}.{" "}
          <button type="button" onClick={clear} className="font-semibold text-electric underline-offset-2 hover:underline">
            Show everyone
          </button>
        </div>
      ) : (
        <>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[960px] border-collapse text-sm">
              <caption className="sr-only">Users of this workspace: role, AI quota and activity</caption>
              <thead>
                <tr className="border-b border-line">
                  <SortHeader label="User" column="name" sort={sort} onSort={sortBy} className="pl-5" />
                  <th scope="col" className={TH_CLASS}>Role</th>
                  <SortHeader label="AI this month" column="ai" sort={sort} onSort={sortBy} />
                  <SortHeader label="Sourced" column="sourced" sort={sort} onSort={sortBy} align="right" />
                  <SortHeader label="LinkedIn" column="outreach" sort={sort} onSort={sortBy} align="right" />
                  <SortHeader label="Last sign-in" column="lastSignIn" sort={sort} onSort={sortBy} />
                  <th scope="col" className={cn(TH_CLASS, "pr-5")}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((user) => (
                  <UserRow key={user.id} user={user} {...rowProps} />
                ))}
              </tbody>
            </table>
          </div>
          <ul className="divide-y divide-line md:hidden">
            {rows.map((user) => (
              <UserCard key={user.id} user={user} {...rowProps} />
            ))}
          </ul>
        </>
      )}

      {onlyMe && !narrowed && (
        <div className="m-5 mt-2 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-violet/25 bg-violet/[0.03] px-5 py-4">
          <div>
            <p className="font-semibold text-ink">Add your first teammate</p>
            <p className="text-sm text-muted">They get a link to choose their password; you set their role and AI quota.</p>
          </div>
          <Button variant="outline" size="sm" leftIcon={<UserPlus className="h-4 w-4" aria-hidden />} onClick={onAdd}>
            Add a user
          </Button>
        </div>
      )}
    </Card>
  );
}

const TH_CLASS = "px-3 py-3 text-left text-[0.6875rem] font-bold uppercase tracking-wider text-muted";

function SortHeader({
  label,
  column,
  sort,
  onSort,
  align = "left",
  className,
}: {
  label: string;
  column: UserSortKey;
  sort: { key: UserSortKey; direction: SortDirection };
  onSort: (key: UserSortKey) => void;
  align?: "left" | "right";
  className?: string;
}) {
  const active = sort.key === column;
  const Icon = !active ? ArrowUpDown : sort.direction === "asc" ? ArrowUp : ArrowDown;
  return (
    <th
      scope="col"
      aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : "none"}
      className={cn(TH_CLASS, align === "right" && "text-right", className)}
    >
      <button
        type="button"
        onClick={() => onSort(column)}
        className={cn(
          "inline-flex items-center gap-1 rounded-md uppercase tracking-wider transition hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric",
          active && "text-ink",
        )}
      >
        {label}
        <Icon className={cn("h-3 w-3", !active && "opacity-40")} aria-hidden />
      </button>
    </th>
  );
}

/* ---- One user ----------------------------------------------------------------- */

const AVATAR_TONES = [
  "bg-violet-soft text-violet",
  "bg-electric-soft text-electric",
  "bg-aqua-soft text-[hsl(186_80%_26%)]",
  "bg-tangerine-soft text-[hsl(20_85%_38%)]",
];

function Avatar({ user }: { user: WorkspaceUser }) {
  const tone = AVATAR_TONES[[...user.id].reduce((sum, c) => sum + c.charCodeAt(0), 0) % AVATAR_TONES.length];
  return (
    <UserAvatar
      userId={user.id}
      name={user.name}
      email={user.email}
      photoVersion={user.photoVersion}
      size={36}
      tone={user.status === "active" ? tone : "border border-dashed border-line bg-surface text-muted"}
    />
  );
}

function Identity({ user, now }: { user: WorkspaceUser; now: Date }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Avatar user={user} />
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-1.5 font-semibold text-ink">
          <span className="truncate">{user.name}</span>
          {user.isSelf && <Badge tone="electric" size="sm">You</Badge>}
        </p>
        {user.jobTitle && <p className="truncate text-xs font-semibold text-ink-soft">{user.jobTitle}</p>}
        <p className="truncate text-xs text-muted">{user.email}</p>
        {user.status === "invited" && (
          <p className="mt-0.5 text-[0.6875rem] font-semibold text-[hsl(32_90%_34%)]" title={`Link valid until ${dateLabel(user.invitationExpiresAt)}`}>
            Invited · link {expiresIn(user.invitationExpiresAt, now)}
          </p>
        )}
        {user.status === "expired" && <p className="mt-0.5 text-[0.6875rem] font-semibold text-danger">Never signed in · link expired</p>}
      </div>
    </div>
  );
}

/** A figure with what it is made of; zeros fade so the real activity stands out. */
function Figure({ value, detail, align = "right" }: { value: number; detail: React.ReactNode; align?: "left" | "right" }) {
  return (
    <div className={cn("tabular-nums", align === "right" && "text-right")}>
      <p className={cn("text-base font-semibold", value > 0 ? "text-ink" : "text-muted/60")}>{count(value)}</p>
      <p className="whitespace-nowrap text-[0.6875rem] text-muted">{detail}</p>
    </div>
  );
}

function ExtensionState({ user }: { user: WorkspaceUser }) {
  if (user.status !== "active") return null;
  return (
    <span
      className={cn("inline-flex items-center gap-1 text-[0.6875rem]", user.linkedinPaired ? "text-success" : "text-muted")}
      title={user.linkedinPaired ? "Their ARIA extension is paired with their LinkedIn." : "They have not connected the ARIA extension yet."}
    >
      <Plug className="h-3 w-3" aria-hidden />
      {user.linkedinPaired ? "Extension connected" : "No extension"}
    </span>
  );
}

interface RowProps {
  user: WorkspaceUser;
  users: WorkspaceUser[];
  now: Date;
  onChanged: () => void;
  onLink: (target: LinkTarget) => void;
}

function RoleSelect({ user, users, onChanged }: Pick<RowProps, "user" | "users" | "onChanged">) {
  const { toast } = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = React.useState(false);
  const sole = isSoleAdmin(users, user);

  async function change(next: Role) {
    if (next === user.role) return;
    if (user.isSelf && user.role === "admin") {
      const ok = await confirm({
        title: `Make yourself ${ROLE_LABEL[next]}?`,
        description: "You will lose access to this page and to the admin settings. Another admin can give it back.",
        confirmLabel: `Become ${ROLE_LABEL[next]}`,
        danger: true,
      });
      if (!ok) return;
    } else if (next === "admin") {
      const ok = await confirm({
        title: `Make ${user.name} an admin?`,
        description: "Admins manage users, AI quotas, API keys and every setting of this workspace.",
        confirmLabel: "Make admin",
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      await call({ action: "role", userId: user.id, role: next });
      toast({ title: `${user.name} is now ${ROLE_LABEL[next]}.`, description: ROLE_DESCRIPTION[next], variant: "success" });
      if (user.isSelf) window.location.reload();
      else onChanged();
    } catch (err) {
      toast({ title: "Role not changed", description: err instanceof Error ? err.message : undefined, variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="w-32" title={sole ? "The only admin: make someone else admin first." : undefined}>
      <Select
        aria-label={`Role of ${user.name}`}
        value={user.role}
        disabled={busy || sole}
        options={ROLE_OPTIONS}
        onChange={(e) => void change(e.target.value as Role)}
        className="h-9 rounded-xl pl-3 text-sm"
      />
      {sole && <p className="mt-1 text-[0.625rem] text-muted">Only admin</p>}
    </div>
  );
}

function InvitationActions({ user, onChanged, onLink }: Pick<RowProps, "user" | "onChanged" | "onLink">) {
  const { toast } = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = React.useState<"link" | "cancel" | null>(null);
  if (user.status === "active") return null;

  async function newLink() {
    setBusy("link");
    try {
      const made = await call<{ token: string; expiresAt: string }>({ action: "invite", userId: user.id });
      onLink({ user, token: made.token, expiresAt: made.expiresAt });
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

  return (
    <div className="flex items-center justify-end gap-1">
      <Button
        variant="outline"
        size="sm"
        loading={busy === "link"}
        disabled={busy !== null}
        leftIcon={<Link2 className="h-3.5 w-3.5" aria-hidden />}
        onClick={() => void newLink()}
        title="Make a new invitation link (the old one stops working)"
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
        className="text-muted hover:text-danger"
        leftIcon={<Trash2 className="h-4 w-4" aria-hidden />}
      />
    </div>
  );
}

function sourcedDetail(user: WorkspaceUser) {
  const a = user.activity;
  return `${plural(a.sourcingRuns, "run")} · ${count(a.profilesRead)} read`;
}

function outreachDetail(user: WorkspaceUser) {
  const a = user.activity;
  return `${count(a.invitationsSent)} inv. · ${count(a.messagesSent)} msg.`;
}

function UserRow(props: RowProps) {
  const { user, now } = props;
  return (
    <tr className="border-b border-line/70 transition-colors last:border-0 hover:bg-ink/[0.015]">
      <td className="py-3 pl-5 pr-3 align-middle">
        <div className="max-w-[300px]">
          <Identity user={user} now={now} />
        </div>
      </td>
      <td className="px-3 py-3 align-middle">
        <RoleSelect user={user} users={props.users} onChanged={props.onChanged} />
      </td>
      <td className="px-3 py-3 align-middle">
        <QuotaCell user={user} onChanged={props.onChanged} />
      </td>
      <td className="px-3 py-3 align-middle">
        <Figure value={user.activity.candidatesAdded} detail={sourcedDetail(user)} />
      </td>
      <td className="px-3 py-3 align-middle">
        <Figure value={user.activity.invitationsSent + user.activity.messagesSent} detail={outreachDetail(user)} />
        <div className="mt-0.5 text-right">
          <ExtensionState user={user} />
        </div>
      </td>
      <td className="whitespace-nowrap px-3 py-3 align-middle text-xs text-ink-soft" title={user.lastSignInAt ? dateLabel(user.lastSignInAt) : undefined}>
        {relativeTime(user.lastSignInAt, now)}
      </td>
      <td className="py-3 pl-3 pr-5 align-middle">
        <InvitationActions user={user} onChanged={props.onChanged} onLink={props.onLink} />
      </td>
    </tr>
  );
}

/** The same row as a card on a phone. */
function UserCard(props: RowProps) {
  const { user, now } = props;
  return (
    <li className="space-y-3 px-5 py-4">
      <div className="flex items-start justify-between gap-3">
        <Identity user={user} now={now} />
        <RoleSelect user={user} users={props.users} onChanged={props.onChanged} />
      </div>
      <QuotaCell user={user} onChanged={props.onChanged} className="w-full" />
      <div className="grid grid-cols-3 gap-3">
        <div>
          <p className="eyebrow">Sourced</p>
          <Figure value={user.activity.candidatesAdded} detail={sourcedDetail(user)} align="left" />
        </div>
        <div>
          <p className="eyebrow">LinkedIn</p>
          <Figure value={user.activity.invitationsSent + user.activity.messagesSent} detail={outreachDetail(user)} align="left" />
        </div>
        <div>
          <p className="eyebrow">Signed in</p>
          <p className="text-sm text-ink-soft">{relativeTime(user.lastSignInAt, now)}</p>
        </div>
      </div>
      <div className="flex items-center justify-between gap-2">
        <ExtensionState user={user} />
        <InvitationActions user={user} onChanged={props.onChanged} onLink={props.onLink} />
      </div>
    </li>
  );
}

/* ---- Quota ------------------------------------------------------------------ */

const QUOTA_PRESETS = [5, 10, 25, 50];

function QuotaCell({ user, onChanged, className }: { user: WorkspaceUser; onChanged: () => void; className?: string }) {
  const { toast } = useToast();
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState("");
  const [problem, setProblem] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const inputId = React.useId();
  const meter = quotaMeter(user.monthAiUsd, user.quotaUsd);
  const quota = user.quotaUsd;

  function start() {
    setDraft(quota === null ? "" : String(quota));
    setProblem(null);
    setEditing(true);
  }

  async function save(value: number | null) {
    setSaving(true);
    setProblem(null);
    try {
      await call({ action: "quota", userId: user.id, quotaUsd: value });
      toast({
        title: value === null ? `${user.name}: no personal AI limit.` : `${user.name}: $${value.toFixed(2)} a month.`,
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

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseQuotaInput(draft);
    if (!parsed.ok) return setProblem(parsed.error);
    void save(parsed.value);
  }

  if (editing) {
    return (
      <form onSubmit={submit} className={cn("w-60", className)} aria-label={`AI quota of ${user.name}`}>
        <div className="flex items-center gap-1">
          <label htmlFor={inputId} className="sr-only">
            Monthly AI quota of {user.name}, in dollars
          </label>
          <span className="text-sm text-muted" aria-hidden>$</span>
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
            className="h-8 w-24 rounded-xl px-3 text-sm"
            aria-invalid={problem ? true : undefined}
          />
          <Button
            type="submit"
            size="icon"
            variant="primary"
            loading={saving}
            aria-label="Save the quota"
            className="h-8 w-8"
            leftIcon={<Check className="h-4 w-4" aria-hidden />}
          />
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="Keep the quota"
            onClick={() => setEditing(false)}
            className="h-8 w-8"
            leftIcon={<X className="h-4 w-4" aria-hidden />}
          />
        </div>
        <div className="mt-1.5 flex flex-wrap gap-1" role="group" aria-label="Quick amounts">
          {QUOTA_PRESETS.map((amount) => (
            <button
              key={amount}
              type="button"
              disabled={saving}
              onClick={() => void save(amount)}
              className={cn(
                "rounded-lg border px-2 py-0.5 text-[0.6875rem] font-semibold tabular-nums transition hover:border-electric/50 hover:text-electric",
                quota === amount ? "border-electric/40 bg-electric-soft text-electric" : "border-line text-ink-soft",
              )}
            >
              ${amount}
            </button>
          ))}
          <button
            type="button"
            disabled={saving}
            onClick={() => void save(null)}
            className={cn(
              "rounded-lg border px-2 py-0.5 text-[0.6875rem] font-semibold transition hover:border-electric/50 hover:text-electric",
              quota === null ? "border-electric/40 bg-electric-soft text-electric" : "border-line text-ink-soft",
            )}
          >
            No limit
          </button>
        </div>
        {problem && <p className="mt-1 text-[0.6875rem] text-danger" role="alert">{problem}</p>}
      </form>
    );
  }

  return (
    <div className={cn("w-60", className)}>
      <div className="flex items-baseline justify-between gap-2">
        <p className="tabular-nums text-sm">
          <span className="font-semibold text-ink">{formatUsd(user.monthAiUsd)}</span>
          <span className="text-muted">{quota === null ? " spent" : ` of $${quota.toFixed(2)}`}</span>
        </p>
        <button
          type="button"
          onClick={start}
          className="inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 text-xs font-semibold text-electric transition hover:bg-electric-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric"
          aria-label={`Change the AI quota of ${user.name}`}
        >
          <Pencil className="h-3 w-3" aria-hidden />
          {quota === null ? "Set limit" : "Edit"}
        </button>
      </div>
      {quota !== null && (
        <Progress value={meter.ratio * 100} tone={meter.tone} className="mt-1.5" aria-label={`${Math.round(meter.ratio * 100)}% of the quota used`} />
      )}
      <p
        className={cn(
          "mt-1 text-[0.6875rem]",
          meter.tone === "danger" ? "font-semibold text-danger" : meter.tone === "warning" ? "font-semibold text-[hsl(32_90%_34%)]" : "text-muted",
        )}
      >
        {meter.note}
      </p>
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
  onCreated: (target: LinkTarget) => void;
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
      onCreated({ user: { name: name.trim() || address.split("@")[0], email: address }, token: made.token, expiresAt: made.expiresAt });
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

function InvitationLinkModal({ value, days, onClose }: { value: LinkTarget | null; days: number; onClose: () => void }) {
  const { toast } = useToast();
  const origin = invitationOrigin(window.location.origin, process.env.NEXT_PUBLIC_APP_URL);
  const url = value ? invitationLink(origin, value.token) : "";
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
          {isLoopbackOrigin(origin) && (
            <p role="alert" className="rounded-xl border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-ink">
              This link points to <b>{origin}</b>: it only opens on this computer. Open ARIA on the address your team uses,
              then make a <b>New link</b>.
            </p>
          )}
          <p className="text-xs text-muted">
            Sending it by email from ARIA comes later. Lost the link? Use <b>New link</b> on the user&apos;s row: the old one stops working.
          </p>
        </div>
      )}
    </Modal>
  );
}
