"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Eye, EyeOff, Loader2 } from "lucide-react";
import { AriaLockup } from "@/components/app/logo";
import { BrowserWarning } from "@/components/app/browser-warning";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { getCurrentUser, signInWithPassword, signOutOnServer } from "@/lib/supabase/workspace";
import { MIN_PASSWORD_LENGTH, passwordProblem, tokenFromHash } from "@/lib/users/model";

/* The page an invitation link opens (public: no session yet). The token is in
 * the URL fragment, never sent to the server in a URL; it is read once, then
 * removed from the address bar. Spec: .scratch/users-admin/spec.md. */

type Check =
  | { state: "loading" }
  | { state: "invalid"; message: string }
  | { state: "valid"; email: string; name: string; workspace: string; expiresAt: string };

async function post(body: Record<string, unknown>) {
  const res = await fetch("/api/auth/invite", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok && data.ok !== false, data };
}

const INVALID: Record<string, string> = {
  expired: "This invitation link has expired. Ask your ARIA admin for a new one.",
  used: "This invitation link was already used or replaced by a newer one. Sign in, or ask your ARIA admin for a new link.",
  unknown: "This invitation link is not valid. Check that you copied all of it, or ask your ARIA admin for a new one.",
};

/** Where a new user lands: the LinkedIn setup (install the extension), or Home for a viewer. */
const landingFor = (role: unknown) => (role === "viewer" ? "/" : "/settings?tab=integrations#linkedin");

export default function InvitePage() {
  const token = React.useRef<string | null>(null);
  const [check, setCheck] = React.useState<Check>({ state: "loading" });
  const [signedInAs, setSignedInAs] = React.useState<string | null>(null);
  const [password, setPassword] = React.useState("");
  const [confirm, setConfirm] = React.useState("");
  const [show, setShow] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [done, setDone] = React.useState(false);

  React.useEffect(() => {
    const found = token.current ?? tokenFromHash(window.location.hash);
    token.current = found;
    // Out of the address bar and the history: the link is a one-time secret.
    if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
    if (!found) {
      setCheck({ state: "invalid", message: INVALID.unknown });
      return;
    }
    void (async () => {
      const { ok, data } = await post({ action: "check", token: found });
      if (!ok) {
        setCheck({ state: "invalid", message: typeof data.error === "string" ? data.error : "Invitations are unavailable right now. Try again in a moment." });
      } else if (data.status === "valid") {
        setCheck({
          state: "valid",
          email: String(data.email ?? ""),
          name: String(data.name ?? ""),
          workspace: String(data.workspace ?? "ARIA"),
          expiresAt: String(data.expiresAt ?? ""),
        });
      } else {
        setCheck({ state: "invalid", message: INVALID[String(data.status)] ?? INVALID.unknown });
      }
    })();
    void getCurrentUser().then((user) => setSignedInAs(user?.email ?? null));
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (check.state !== "valid" || !token.current) return;
    const issue = passwordProblem(password, check.email);
    if (issue) return setProblem(issue);
    if (password !== confirm) return setProblem("The two passwords are different.");
    setSaving(true);
    setProblem(null);
    const { ok, data } = await post({ action: "accept", token: token.current, password });
    if (!ok) {
      setSaving(false);
      setProblem(typeof data.error === "string" ? data.error : "The password could not be set. Try again.");
      return;
    }
    setDone(true);
    // Whoever was signed in on this browser is signed out; the server then
    // signs the new member in (httpOnly session cookies).
    await signOutOnServer();
    const signedIn = await signInWithPassword(check.email, password);
    if (signedIn.ok) {
      // Full load so the workspace store starts with the new session.
      window.location.href = landingFor(data.role);
      return;
    }
    setSaving(false);
  }

  return (
    <div className="min-h-screen bg-paper text-ink">
      <main className="mx-auto flex min-h-screen w-full max-w-md flex-col px-6 py-8">
        <AriaLockup />
        <div className="my-auto py-12 animate-fade-in">
          {check.state === "loading" && (
            <p className="flex items-center gap-2 text-sm text-muted" role="status">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Checking your invitation…
            </p>
          )}

          {check.state === "invalid" && (
            <>
              <h1 className="text-3xl font-bold tracking-tight">Invitation link</h1>
              <p role="alert" className="mt-6 flex items-start gap-2 rounded-2xl bg-danger-soft px-4 py-3 text-sm text-danger">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                <span>{check.message}</span>
              </p>
              <Link href="/login" className="mt-6 inline-block text-sm font-semibold text-electric underline-offset-2 hover:underline">
                Go to sign-in
              </Link>
            </>
          )}

          {check.state === "valid" && done && (
            <>
              <h1 className="flex items-center gap-2 text-3xl font-bold tracking-tight">
                <CheckCircle2 className="h-7 w-7 text-success" aria-hidden /> Password set
              </h1>
              <p className="mt-3 text-base leading-relaxed text-ink-soft">
                {saving ? "Signing you in…" : "Your account is ready."}
              </p>
              {!saving && (
                <Link href="/login" className="mt-6 inline-block text-sm font-semibold text-electric underline-offset-2 hover:underline">
                  Sign in with {check.email}
                </Link>
              )}
            </>
          )}

          {check.state === "valid" && !done && (
            <>
              <h1 className="text-[2.25rem] font-bold leading-[1.1] tracking-tight">
                Welcome{check.name ? `, ${check.name}` : ""}
              </h1>
              <p className="mt-3 text-base leading-relaxed text-ink-soft">
                You are invited to <b>{check.workspace}</b> on ARIA. Choose a password for <b>{check.email}</b>; you will use it to sign in.
              </p>
              <BrowserWarning className="mt-6" />
              {signedInAs && signedInAs !== check.email && (
                <p className="mt-6 rounded-2xl border border-line bg-surface px-4 py-3 text-sm text-ink-soft">
                  This browser is signed in as <b>{signedInAs}</b>. Setting the password signs it out and into {check.email}.
                </p>
              )}
              <form onSubmit={submit} className="mt-8 space-y-5" noValidate>
                <input type="email" name="username" autoComplete="username" value={check.email} readOnly hidden />
                <Field label="New password" htmlFor="invite-password" hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}>
                  <div className="relative">
                    <Input
                      id="invite-password"
                      type={show ? "text" : "password"}
                      autoComplete="new-password"
                      autoFocus
                      required
                      minLength={MIN_PASSWORD_LENGTH}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="h-12 pr-12"
                    />
                    <button
                      type="button"
                      onClick={() => setShow((v) => !v)}
                      aria-label={show ? "Hide password" : "Show password"}
                      aria-pressed={show}
                      className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-muted transition-colors hover:bg-ink/5 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric"
                    >
                      {show ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
                    </button>
                  </div>
                </Field>
                <Field label="Confirm the password" htmlFor="invite-confirm">
                  <Input
                    id="invite-confirm"
                    type={show ? "text" : "password"}
                    autoComplete="new-password"
                    required
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    className="h-12"
                  />
                </Field>
                {problem && (
                  <p role="alert" className="flex items-start gap-2 text-sm text-danger">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                    <span>{problem}</span>
                  </p>
                )}
                <Button type="submit" size="lg" className="w-full" loading={saving}>
                  Set my password and sign in
                </Button>
                <p className="text-xs text-muted">This link works once. It expires on {new Date(check.expiresAt).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}.</p>
              </form>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
