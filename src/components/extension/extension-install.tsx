"use client";

import * as React from "react";
import { AlertTriangle, Check, Copy, Download, RefreshCw } from "lucide-react";
import { Button, useToast } from "@/components/ui";
import { useBrowser } from "@/components/app/browser-warning";
import { CHROME_DOWNLOAD_URL } from "@/lib/browser-support";
import { extensionOutdated } from "@/lib/extension/version";
import { cn } from "@/lib/utils";

/* Installing the ARIA Chrome extension from the app (owner 2026-12-08). The
 * zip comes from /api/extension/download, already set to this ARIA's
 * address; Chrome then loads it as an unpacked extension (no store listing
 * yet). Browsers refuse links to chrome:// pages, hence the copy button. */

const EXTENSIONS_PAGE = "chrome://extensions";
const FOLDER = "aria-linkedin-extension";

/** The version this ARIA hands out (null until known or when unavailable). */
export function useLatestExtensionVersion(): string | null {
  const [version, setVersion] = React.useState<string | null>(null);
  React.useEffect(() => {
    let live = true;
    fetch("/api/extension", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { version?: unknown } | null) => {
        if (live && typeof data?.version === "string") setVersion(data.version);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return version;
}

function downloadHref(): string {
  return `/api/extension/download?origin=${encodeURIComponent(window.location.origin)}`;
}

function DownloadButton({ label, version }: { label: string; version: string | null }) {
  const [href, setHref] = React.useState("/api/extension/download");
  React.useEffect(() => setHref(downloadHref()), []);
  return (
    <a
      href={href}
      download
      className="inline-flex h-10 items-center gap-2 rounded-2xl bg-gradient-to-r from-violet to-electric px-4 text-sm font-semibold text-white shadow-soft transition hover:opacity-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-electric"
    >
      <Download className="h-4 w-4" aria-hidden />
      {label}
      {version ? <span className="font-normal opacity-80">v{version}</span> : null}
    </a>
  );
}

function CopyExtensionsPage() {
  const { toast } = useToast();
  const [copied, setCopied] = React.useState(false);
  return (
    <button
      type="button"
      onClick={() =>
        void navigator.clipboard.writeText(EXTENSIONS_PAGE).then(
          () => {
            setCopied(true);
            toast({ title: "Copied. Paste it in Chrome's address bar.", variant: "success" });
          },
          () => toast({ title: "Copy blocked", description: `Type ${EXTENSIONS_PAGE} in the address bar.`, variant: "warning" }),
        )
      }
      className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2 py-0.5 font-mono text-xs text-ink transition hover:border-electric/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric"
      aria-label={`Copy ${EXTENSIONS_PAGE}`}
    >
      {EXTENSIONS_PAGE}
      {copied ? <Check className="h-3 w-3 text-success" aria-hidden /> : <Copy className="h-3 w-3 text-muted" aria-hidden />}
    </button>
  );
}

/** The install steps, or the installed state with an update when one exists. */
export function ExtensionInstall({ detected, version }: { detected: boolean; version: string | null }) {
  const latest = useLatestExtensionVersion();
  const browser = useBrowser();
  const outdated = detected && extensionOutdated(version, latest);

  if (detected && !outdated) {
    return <span>Installed in this browser (v{version}).</span>;
  }
  if (outdated) return <ExtensionUpdate installed={version} latest={latest} />;

  const steps: React.ReactNode[] = [
    <>Download the extension. It is already set to this ARIA.</>,
    <>
      Unzip it and keep the <b>{FOLDER}</b> folder somewhere it stays (Documents, for example): Chrome runs it from there.
    </>,
    <>
      In Chrome, open <CopyExtensionsPage /> and turn on <b>Developer mode</b> (top right).
    </>,
    <>
      Click <b>Load unpacked</b> and choose the <b>{FOLDER}</b> folder (the one that holds <span className="font-mono">manifest.json</span>).
    </>,
    <>Come back to this tab and reload it.</>,
  ];
  return (
    <div className="space-y-3">
      {browser && browser.kind !== "chrome" && (
        // The page banner says what will not work; here, only what to do.
        <p className="flex items-start gap-2 rounded-xl bg-warning-soft px-3 py-2 text-ink">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[hsl(32_90%_34%)]" aria-hidden />
          <span>
            You are in {browser.name}: install the extension from Google Chrome.{" "}
            <a href={CHROME_DOWNLOAD_URL} target="_blank" rel="noreferrer" className="font-semibold text-electric underline-offset-2 hover:underline">
              Get Chrome
            </a>
          </span>
        </p>
      )}
      <ol className="space-y-1.5">
        {steps.map((step, i) => (
          <li key={i} className="flex gap-2">
            <span className="mt-px inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ink/[0.06] text-[0.6875rem] font-bold text-ink-soft">
              {i + 1}
            </span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-3">
        <DownloadButton label="Download the extension" version={latest} />
        <Button
          variant="outline"
          size="sm"
          leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden />}
          onClick={() => window.location.reload()}
        >
          I installed it: reload
        </Button>
      </div>
    </div>
  );
}

/** The copy in this browser is older than the one this ARIA hands out. */
export function ExtensionUpdate({ installed, latest, className }: { installed: string | null; latest: string | null; className?: string }) {
  return (
    <div className={cn("space-y-2", className)}>
      <p>
        A newer ARIA extension is available (v{latest}; this browser has v{installed}). Download it, put the new <b>{FOLDER}</b>{" "}
        folder in place of the old one (same place: Chrome keeps your connection), then click the extension&apos;s reload arrow in{" "}
        <CopyExtensionsPage />.
      </p>
      <DownloadButton label="Download the update" version={latest} />
    </div>
  );
}
