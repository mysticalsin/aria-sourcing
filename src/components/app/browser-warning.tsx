"use client";

import * as React from "react";
import { AlertTriangle, X } from "lucide-react";
import { CHROME_DOWNLOAD_URL, browserWarning, currentBrowser, type BrowserInfo } from "@/lib/browser-support";
import { cn } from "@/lib/utils";

const DISMISS_KEY = "aria.browserWarning.dismissed";

function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

/** This browser as seen after mount (null on the server and the first render). */
export function useBrowser(): BrowserInfo | null {
  const [info, setInfo] = React.useState<BrowserInfo | null>(null);
  React.useEffect(() => setInfo(currentBrowser()), []);
  return info;
}

/** Not desktop Chrome: say which features will not work. `dismissible`: the
 *  app shell lets it be closed (remembered in this browser); pages about the
 *  extension keep it. */
export function BrowserWarning({ dismissible = false, className }: { dismissible?: boolean; className?: string }) {
  const info = useBrowser();
  const [dismissed, setDismissed] = React.useState<string | null>(null);
  React.useEffect(() => setDismissed(readDismissed()), []);
  if (!info) return null;
  const warning = browserWarning(info);
  const key = `${info.kind}:${info.name}`;
  if (!warning || (dismissible && dismissed === key)) return null;

  function dismiss() {
    setDismissed(key);
    try {
      window.localStorage.setItem(DISMISS_KEY, key);
    } catch {
      // Private window or blocked storage: closed for this page only.
    }
  }

  return (
    <div
      role="status"
      className={cn(
        "flex items-start gap-3 rounded-2xl border border-warning/30 bg-warning-soft px-4 py-3 text-sm text-ink animate-fade-in",
        className,
      )}
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[hsl(32_90%_34%)]" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{warning.title}</p>
        <p className="mt-0.5 text-ink-soft">
          {warning.body}{" "}
          {info.kind !== "mobile" && (
            <a href={CHROME_DOWNLOAD_URL} target="_blank" rel="noreferrer" className="font-semibold text-electric underline-offset-2 hover:underline">
              Get Chrome
            </a>
          )}
        </p>
      </div>
      {dismissible && (
        <button
          type="button"
          onClick={dismiss}
          aria-label="Hide this warning"
          className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-ink/5 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      )}
    </div>
  );
}
