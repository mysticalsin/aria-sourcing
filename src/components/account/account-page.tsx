"use client";

import * as React from "react";
import Link from "next/link";
import {
  Camera,
  Eye,
  EyeOff,
  Gauge,
  KeyRound,
  Linkedin,
  Lock,
  LogOut,
  Plug,
  Trash2,
  UserRound,
} from "lucide-react";
import { Badge, Button, Card, EmptyState, Field, Input, Progress, useConfirm, useToast } from "@/components/ui";
import { formatUsd } from "@/components/costs/cost-dashboard";
import { UserAvatar } from "@/components/account/user-avatar";
import {
  ACCOUNT_CHANGED_EVENT,
  JOB_TITLE_MAX,
  NAME_MAX,
  PHOTO_SIZE,
  centreSquare,
  profileProblem,
  type AccountReport,
} from "@/lib/account/model";
import { ROLE_DESCRIPTION, ROLE_LABEL } from "@/lib/rbac";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { supabaseEnabled } from "@/lib/supabase/config";
import { MIN_PASSWORD_LENGTH, passwordProblem, quotaMeter, relativeTime } from "@/lib/users/model";
import { cn } from "@/lib/utils";

/* ---- Helpers ----------------------------------------------------------------- */

async function send<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string } & T;
  if (!res.ok || data.ok === false) throw new Error(data.error || "Not saved. Try again.");
  return data;
}

const announce = () => window.dispatchEvent(new Event(ACCOUNT_CHANGED_EVENT));

/** Crop the largest centred square, resize it to PHOTO_SIZE, encode as JPEG. */
async function squarePhoto(file: File): Promise<Blob> {
  if (!file.type.startsWith("image/")) throw new Error("Choose an image (JPEG, PNG or WebP).");
  if (file.size > 15_000_000) throw new Error("This image is too large (15 MB at most).");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("This image cannot be read here. Use a JPEG or PNG.");
  }
  const { x, y, size } = centreSquare(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = PHOTO_SIZE;
  canvas.height = PHOTO_SIZE;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("This browser cannot prepare the photo.");
  g.fillStyle = "#ffffff"; // a transparent PNG gets a white background, not black
  g.fillRect(0, 0, PHOTO_SIZE, PHOTO_SIZE);
  g.imageSmoothingQuality = "high";
  g.drawImage(bitmap, x, y, size, size, 0, 0, PHOTO_SIZE, PHOTO_SIZE);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.86));
  if (!blob) throw new Error("This browser cannot prepare the photo.");
  return blob;
}

const count = (value: number) => Math.round(value).toLocaleString("en-US");

function dateLabel(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

/* ---- Page body ---------------------------------------------------------------- */

export function AccountPage() {
  const [account, setAccount] = React.useState<AccountReport | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setError(null);
    try {
      const data = await send<{ account: AccountReport }>("/api/account", { cache: "no-store" });
      setAccount(data.account);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Your account is unavailable right now.");
    }
  }, []);

  React.useEffect(() => {
    if (supabaseEnabled) void load();
  }, [load]);

  if (!supabaseEnabled) {
    return (
      <EmptyState
        icon={<UserRound className="h-6 w-6" aria-hidden />}
        title="Accounts need the server"
        description="This copy of ARIA runs in the browser only (demo mode): there is no personal account to manage."
      />
    );
  }
  if (error && !account) {
    return (
      <EmptyState
        icon={<UserRound className="h-6 w-6" aria-hidden />}
        title="Your account is not available"
        description={error}
        action={<Button variant="outline" size="sm" onClick={() => void load()}>Try again</Button>}
      />
    );
  }
  if (!account) {
    return (
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]" aria-busy="true">
        <div className="skeleton h-96 rounded-3xl" />
        <div className="skeleton h-96 rounded-3xl" />
      </div>
    );
  }

  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
      <div className="space-y-5">
        <ProfileCard account={account} onSaved={setAccount} />
        <SecurityCard account={account} />
      </div>
      <div className="space-y-5">
        <UsageCard account={account} />
        <AccessCard account={account} />
      </div>
    </div>
  );
}

function Section({ title, description, icon, children }: { title: string; description?: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card className="p-6">
      <div className="mb-5 flex items-start gap-3">
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-soft text-violet" aria-hidden>
          {icon}
        </span>
        <div>
          <h2 className="text-base font-bold text-ink">{title}</h2>
          {description && <p className="text-sm text-muted">{description}</p>}
        </div>
      </div>
      {children}
    </Card>
  );
}

/* ---- Profile: photo, name, job title -------------------------------------------- */

function ProfileCard({ account, onSaved }: { account: AccountReport; onSaved: (account: AccountReport) => void }) {
  const { toast } = useToast();
  const [name, setName] = React.useState(account.name);
  const [jobTitle, setJobTitle] = React.useState(account.jobTitle ?? "");
  const [saving, setSaving] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const dirty = name.trim() !== account.name || jobTitle.trim() !== (account.jobTitle ?? "");

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const issue = profileProblem({ name, jobTitle });
    if (issue) return setProblem(issue);
    setSaving(true);
    setProblem(null);
    try {
      const data = await send<{ account: AccountReport }>("/api/account", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, jobTitle }),
      });
      onSaved(data.account);
      setName(data.account.name);
      setJobTitle(data.account.jobTitle ?? "");
      announce();
      toast({ title: "Profile saved.", variant: "success" });
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Not saved.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section title="Profile" description="How your teammates see you in ARIA." icon={<UserRound className="h-4 w-4" />}>
      <PhotoPicker account={account} onChanged={(photoVersion) => onSaved({ ...account, photoVersion })} />
      <form onSubmit={save} className="mt-6 space-y-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" htmlFor="account-name">
            <Input id="account-name" autoComplete="name" value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Job title" htmlFor="account-title" hint="Shown under your name, e.g. on the Users page.">
            <Input
              id="account-title"
              autoComplete="organization-title"
              placeholder="e.g. Talent Acquisition Manager"
              value={jobTitle}
              maxLength={JOB_TITLE_MAX}
              onChange={(e) => setJobTitle(e.target.value)}
            />
          </Field>
        </div>
        <Field label="Email" htmlFor="account-email" hint="You sign in with it. Ask an admin of your workspace to change it.">
          <div className="relative">
            <Input id="account-email" value={account.email} readOnly aria-readonly className="pr-10 text-ink-soft" />
            <Lock className="pointer-events-none absolute right-3.5 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
          </div>
        </Field>
        {problem && <p role="alert" className="text-sm text-danger">{problem}</p>}
        <div className="flex items-center gap-2">
          <Button type="submit" variant="primary" loading={saving} disabled={!dirty}>
            Save changes
          </Button>
          {dirty && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setName(account.name);
                setJobTitle(account.jobTitle ?? "");
                setProblem(null);
              }}
            >
              Cancel
            </Button>
          )}
        </div>
      </form>
    </Section>
  );
}

function PhotoPicker({ account, onChanged }: { account: AccountReport; onChanged: (photoVersion: string | null) => void }) {
  const { toast } = useToast();
  const input = React.useRef<HTMLInputElement>(null);
  const [busy, setBusy] = React.useState<"upload" | "remove" | null>(null);
  const [dragging, setDragging] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);

  async function upload(file: File | undefined) {
    if (!file) return;
    setBusy("upload");
    setProblem(null);
    try {
      const blob = await squarePhoto(file);
      const data = await send<{ photoVersion: string }>("/api/account/photo", {
        method: "PUT",
        headers: { "Content-Type": "image/jpeg" },
        body: blob,
      });
      onChanged(data.photoVersion);
      announce();
      toast({ title: "Photo updated.", variant: "success" });
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "The photo was not saved.");
    } finally {
      setBusy(null);
      if (input.current) input.current.value = "";
    }
  }

  async function remove() {
    setBusy("remove");
    setProblem(null);
    try {
      await send("/api/account/photo", { method: "DELETE" });
      onChanged(null);
      announce();
      toast({ title: "Photo removed.", variant: "success" });
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "The photo was not removed.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-5">
      <button
        type="button"
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void upload(e.dataTransfer.files[0]);
        }}
        aria-label={account.photoVersion ? "Change your photo" : "Add a photo"}
        className={cn(
          "group relative rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-electric",
          dragging && "ring-4 ring-electric/40",
        )}
      >
        <UserAvatar
          userId={account.id}
          name={account.name}
          email={account.email}
          photoVersion={account.photoVersion}
          size={88}
          tone="gradient-purple text-white"
        />
        <span className="absolute inset-0 flex items-center justify-center rounded-full bg-ink/45 text-white opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100">
          <Camera className="h-6 w-6" aria-hidden />
        </span>
      </button>
      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            loading={busy === "upload"}
            disabled={busy !== null}
            leftIcon={<Camera className="h-3.5 w-3.5" aria-hidden />}
            onClick={() => input.current?.click()}
          >
            {account.photoVersion ? "Change photo" : "Add a photo"}
          </Button>
          {account.photoVersion && (
            <Button
              variant="ghost"
              size="sm"
              loading={busy === "remove"}
              disabled={busy !== null}
              leftIcon={<Trash2 className="h-3.5 w-3.5" aria-hidden />}
              onClick={() => void remove()}
            >
              Remove
            </Button>
          )}
        </div>
        <p className="text-xs text-muted">JPEG, PNG or WebP, or drop an image on the circle. ARIA keeps a centred square.</p>
        {problem && <p role="alert" className="text-xs text-danger">{problem}</p>}
      </div>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => void upload(e.target.files?.[0])}
      />
    </div>
  );
}

/* ---- Password and sessions -------------------------------------------------------- */

function SecurityCard({ account }: { account: AccountReport }) {
  const { toast } = useToast();
  const confirm = useConfirm();
  const [current, setCurrent] = React.useState("");
  const [next, setNext] = React.useState("");
  const [again, setAgain] = React.useState("");
  const [show, setShow] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [leaving, setLeaving] = React.useState(false);

  async function change(e: React.FormEvent) {
    e.preventDefault();
    const issue = passwordProblem(next, account.email);
    if (issue) return setProblem(issue);
    if (next !== again) return setProblem("The two new passwords are different.");
    setSaving(true);
    setProblem(null);
    try {
      await send("/api/account/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ current, next }),
      });
      // GoTrue ends every session of the account on a password change (this one
      // included): sign this browser back in with the new password at once.
      const supabase = getBrowserSupabase();
      const relogin = supabase
        ? await supabase.auth.signInWithPassword({ email: account.email, password: next }).catch((cause: unknown) => ({ error: cause }))
        : { error: "no client" };
      if (relogin.error) {
        window.location.href = `/login?error=${encodeURIComponent("Your password was changed: sign in with the new one.")}`;
        return;
      }
      setCurrent("");
      setNext("");
      setAgain("");
      toast({ title: "Password changed.", description: "Your other devices are signed out.", variant: "success" });
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "The password was not changed.");
    } finally {
      setSaving(false);
    }
  }

  async function signOutEverywhere() {
    const ok = await confirm({
      title: "Sign out on every device?",
      description: "Every ARIA session of yours ends, this one included. You sign in again with your password.",
      confirmLabel: "Sign out everywhere",
      danger: true,
    });
    if (!ok) return;
    setLeaving(true);
    await getBrowserSupabase()?.auth.signOut({ scope: "global" }).catch(() => undefined);
    window.location.href = "/login";
  }

  const type = show ? "text" : "password";
  return (
    <Section title="Password and sessions" icon={<KeyRound className="h-4 w-4" />}>
      {account.passwordSignIn ? (
        <form onSubmit={change} className="space-y-4" noValidate>
          <input type="email" name="username" autoComplete="username" value={account.email} readOnly hidden />
          <Field label="Current password" htmlFor="account-current">
            <div className="relative">
              <Input
                id="account-current"
                type={type}
                autoComplete="current-password"
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
                className="pr-12"
              />
              <button
                type="button"
                onClick={() => setShow((v) => !v)}
                aria-label={show ? "Hide passwords" : "Show passwords"}
                aria-pressed={show}
                className="absolute right-1.5 top-1/2 z-10 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-muted transition-colors hover:bg-ink/5 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric"
              >
                {show ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
              </button>
            </div>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="New password" htmlFor="account-next" hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}>
              <Input id="account-next" type={type} autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
            </Field>
            <Field label="New password again" htmlFor="account-again">
              <Input id="account-again" type={type} autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
            </Field>
          </div>
          {problem && <p role="alert" className="text-sm text-danger">{problem}</p>}
          <Button type="submit" variant="primary" loading={saving} disabled={!current || !next || !again}>
            Change password
          </Button>
        </form>
      ) : (
        <p className="text-sm text-muted">You sign in with Microsoft: your password is managed there.</p>
      )}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
        <div>
          <p className="text-sm font-semibold text-ink">Signed in elsewhere?</p>
          <p className="text-xs text-muted">Last sign-in {relativeTime(account.lastSignInAt, new Date()).toLowerCase()}. Lost a laptop? End every session.</p>
        </div>
        <Button variant="outline" size="sm" loading={leaving} leftIcon={<LogOut className="h-3.5 w-3.5" aria-hidden />} onClick={() => void signOutEverywhere()}>
          Sign out everywhere
        </Button>
      </div>
    </Section>
  );
}

/* ---- Usage this month --------------------------------------------------------------- */

function UsageCard({ account }: { account: AccountReport }) {
  const meter = quotaMeter(account.ai.monthUsd, account.ai.quotaUsd);
  const a = account.activity;
  const figures = [
    { label: "Candidates sourced", value: a.candidatesAdded },
    { label: "Profiles read", value: a.profilesRead },
    { label: "LinkedIn invitations", value: a.invitationsSent },
    { label: "LinkedIn messages", value: a.messagesSent },
  ];
  return (
    <Section title="This month" description="Since the 1st (UTC)." icon={<Gauge className="h-4 w-4" />}>
      <div className="rounded-2xl border border-line bg-ink/[0.015] p-4">
        <div className="flex items-baseline justify-between gap-2">
          <p className="text-sm font-semibold text-ink">AI used</p>
          <p className="tabular-nums text-sm">
            <span className="text-lg font-bold text-ink">{formatUsd(account.ai.monthUsd)}</span>
            <span className="text-muted">{account.ai.quotaUsd === null ? "" : ` of $${account.ai.quotaUsd.toFixed(2)}`}</span>
          </p>
        </div>
        {account.ai.quotaUsd !== null && (
          <Progress value={meter.ratio * 100} tone={meter.tone} className="mt-2" aria-label={`${Math.round(meter.ratio * 100)}% of your AI quota used`} />
        )}
        <p className={cn("mt-1.5 text-xs", meter.tone === "danger" ? "font-semibold text-danger" : meter.tone === "warning" ? "font-semibold text-[hsl(32_90%_34%)]" : "text-muted")}>
          {account.ai.quotaUsd === null ? "No personal limit: the workspace limits apply." : meter.note}
        </p>
        <p className="mt-1 text-[0.6875rem] text-muted">Your quota is set by an admin of your workspace and starts again on the 1st.</p>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-3">
        {figures.map((f) => (
          <div key={f.label} className="rounded-2xl border border-line px-4 py-3">
            <dt className="text-xs text-muted">{f.label}</dt>
            <dd className={cn("text-xl font-bold tabular-nums", f.value > 0 ? "text-ink" : "text-muted/60")}>{count(f.value)}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

/* ---- Access and LinkedIn --------------------------------------------------------------- */

function AccessCard({ account }: { account: AccountReport }) {
  return (
    <Section title="Access" icon={<Lock className="h-4 w-4" />}>
      <dl className="space-y-3 text-sm">
        <div className="flex items-start justify-between gap-3">
          <dt className="text-muted">Role</dt>
          <dd className="text-right">
            <Badge tone="electric" size="sm">{ROLE_LABEL[account.role]}</Badge>
            <p className="mt-1 max-w-[16rem] text-xs text-muted">{ROLE_DESCRIPTION[account.role]}</p>
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted">Workspace</dt>
          <dd className="font-semibold text-ink">{account.workspace}</dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted">Member since</dt>
          <dd className="text-ink">{dateLabel(account.createdAt)}</dd>
        </div>
      </dl>
      <div className="mt-5 flex items-center justify-between gap-3 rounded-2xl border border-line px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#0a66c2] text-white" aria-hidden>
            <Linkedin className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-ink">LinkedIn extension</p>
            <p className={cn("flex items-center gap-1 text-xs", account.linkedinPaired ? "text-success" : "text-muted")}>
              <Plug className="h-3 w-3" aria-hidden />
              {account.linkedinPaired ? "Connected" : "Not connected"}
            </p>
          </div>
        </div>
        <Link
          href="/settings?tab=integrations#linkedin"
          className="shrink-0 rounded-full border border-ink/15 px-3 py-1.5 text-xs font-semibold text-ink transition hover:border-ink/30"
        >
          {account.linkedinPaired ? "Manage" : "Set up"}
        </Link>
      </div>
    </Section>
  );
}
