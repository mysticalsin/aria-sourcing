/* ============================================================================
   Which browser is this? ARIA's LinkedIn features run through the ARIA Chrome
   extension (extensions/linkedin-bridge): profile reads after a scan, "Add to
   ARIA", invitations and messages. Owner 2026-12-08: warn anyone not on
   Chrome that some features will not work.

   chrome   — desktop Google Chrome: everything works.
   chromium — another Chromium browser (Edge, Brave, Opera...): it can load
              Chrome extensions, but only Chrome is supported.
   other    — Firefox, Safari...: the extension cannot be installed.
   mobile   — a phone or tablet: no extensions at all.
   ========================================================================== */

export type BrowserKind = "chrome" | "chromium" | "other" | "mobile";

export interface BrowserInfo {
  kind: BrowserKind;
  /** Human name for the message ("Firefox", "Microsoft Edge", "this browser"). */
  name: string;
}

export interface BrowserEvidence {
  userAgent: string;
  /** navigator.userAgentData.brands (Chromium browsers only). */
  brands?: readonly { brand: string }[] | null;
  /** navigator.userAgentData.mobile. */
  mobile?: boolean | null;
  /** navigator.brave exists (Brave hides itself from the user agent). */
  isBrave?: boolean;
}

const CHROMIUM_BRANDS: [RegExp, string][] = [
  [/^Microsoft Edge$/i, "Microsoft Edge"],
  [/^Opera( GX)?$/i, "Opera"],
  [/^Brave$/i, "Brave"],
  [/^YaBrowser$/i, "Yandex Browser"],
];

const CHROMIUM_UA: [RegExp, string][] = [
  [/\bEdg(e|A|iOS)?\//, "Microsoft Edge"],
  [/\bOPR\//, "Opera"],
  [/\bVivaldi\//, "Vivaldi"],
  [/\bYaBrowser\//, "Yandex Browser"],
];

export function detectBrowser(evidence: BrowserEvidence): BrowserInfo {
  const ua = evidence.userAgent || "";
  if (evidence.mobile === true || /\b(Android|iPhone|iPad|iPod)\b|\bMobile\b/.test(ua)) {
    return { kind: "mobile", name: "a phone or tablet" };
  }
  if (evidence.isBrave) return { kind: "chromium", name: "Brave" };

  const brands = (evidence.brands ?? []).map((b) => b.brand);
  if (brands.length) {
    // Only Chromium browsers expose userAgentData brands.
    for (const [pattern, name] of CHROMIUM_BRANDS) if (brands.some((b) => pattern.test(b))) return { kind: "chromium", name };
    if (brands.includes("Google Chrome")) return { kind: "chrome", name: "Google Chrome" };
    return { kind: "chromium", name: "this Chromium browser" };
  }
  for (const [pattern, name] of CHROMIUM_UA) if (pattern.test(ua)) return { kind: "chromium", name };
  if (/\bFirefox\//.test(ua)) return { kind: "other", name: "Firefox" };
  if (/HeadlessChrome\/|\bChromium\//.test(ua)) return { kind: "chromium", name: "this Chromium browser" };
  if (/\bChrome\//.test(ua)) return { kind: "chrome", name: "Google Chrome" };
  if (/\bSafari\//.test(ua)) return { kind: "other", name: "Safari" };
  return { kind: "other", name: "this browser" };
}

/** Read the evidence in the browser (never on the server). */
export function currentBrowser(): BrowserInfo | null {
  if (typeof navigator === "undefined") return null;
  const nav = navigator as Navigator & {
    userAgentData?: { brands?: { brand: string }[]; mobile?: boolean };
    brave?: unknown;
  };
  return detectBrowser({
    userAgent: nav.userAgent,
    brands: nav.userAgentData?.brands ?? null,
    mobile: nav.userAgentData?.mobile ?? null,
    isBrave: Boolean(nav.brave),
  });
}

export const CHROME_DOWNLOAD_URL = "https://www.google.com/chrome/";

/** The warning for this browser, or null on desktop Chrome. */
export function browserWarning(info: BrowserInfo): { title: string; body: string } | null {
  switch (info.kind) {
    case "chrome":
      return null;
    case "chromium":
      return {
        title: `ARIA is made for Google Chrome, not ${info.name}`,
        body: `${info.name.charAt(0).toUpperCase()}${info.name.slice(1)} can load Chrome extensions, but the ARIA LinkedIn extension is only supported in Chrome: reading LinkedIn profiles, invitations and messages may not work here.`,
      };
    case "mobile":
      return {
        title: "LinkedIn features need Chrome on a computer",
        body: "The ARIA LinkedIn extension cannot run on a phone or tablet: profile reads, invitations and messages will not work here. Everything else does.",
      };
    default:
      return {
        title: `Some features will not work in ${info.name}`,
        body: `The ARIA LinkedIn extension runs in Google Chrome only: reading LinkedIn profiles, adding them to ARIA, invitations and messages will not work in ${info.name}. Open ARIA in Chrome to use everything.`,
      };
  }
}
