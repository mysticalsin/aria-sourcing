/* ============================================================================
   The ARIA Chrome extension, packaged for download (owner 2026-12-08: users
   install it easily from the app).

   The zip holds extensions/linkedin-bridge with this ARIA's address already
   set: config.js names it, and an https address is added to the manifest's
   host permissions (so the extension may call it and its page script runs
   there without a permission prompt). Install: unzip, chrome://extensions,
   Developer mode, Load unpacked, then "Connect in one click" in ARIA.

   An http address other than localhost is refused: the extension only talks
   to localhost or https (its pairing code would travel in clear text).
   ========================================================================== */

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { zip, type ZipEntry } from "./zip";

/** Folder name inside the zip: the one to pick in "Load unpacked". */
export const EXTENSION_FOLDER = "aria-linkedin-extension";
const SKIPPED = new Set(["package.json", ".DS_Store"]);
const CONFIG_LINE = /^export const DEFAULT_ARIA_URL = "[^"\n]*";$/m;

export function extensionSourceDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.ARIA_EXTENSION_DIR?.trim() || path.join(process.cwd(), "extensions", "linkedin-bridge");
}

export function extensionVersion(dir = extensionSourceDir()): string | null {
  try {
    const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")) as { version?: unknown };
    return typeof manifest.version === "string" ? manifest.version : null;
  } catch {
    return null;
  }
}

const isLocal = (url: URL) => url.hostname === "localhost" || url.hostname === "127.0.0.1";

/** The ARIA origin the extension may be set to, or why not. */
export function extensionOrigin(raw: string): { ok: true; origin: string; https: boolean } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: "That ARIA address is not a URL." };
  }
  if (url.username || url.password || (url.protocol !== "https:" && url.protocol !== "http:")) {
    return { ok: false, error: "That ARIA address is not a web address." };
  }
  if (url.protocol === "http:" && !isLocal(url)) {
    return {
      ok: false,
      error: `This ARIA is served over plain http (${url.origin}). The extension only talks to localhost or an https address: serve ARIA over https first.`,
    };
  }
  return { ok: true, origin: url.origin, https: url.protocol === "https:" };
}

function files(dir: string, prefix = ""): { name: string; file: string }[] {
  return readdirSync(dir).sort().flatMap((entry) => {
    if (SKIPPED.has(entry) || entry.startsWith(".")) return [];
    const file = path.join(dir, entry);
    return statSync(file).isDirectory() ? files(file, `${prefix}${entry}/`) : [{ name: `${prefix}${entry}`, file }];
  });
}

/** The manifest of the downloaded copy: an https ARIA joins the host permissions. */
export function packagedManifest(source: string, origin: string, https: boolean): string {
  const manifest = JSON.parse(source) as { host_permissions?: string[] };
  if (https) {
    const host = `${origin}/*`;
    manifest.host_permissions = [...new Set([...(manifest.host_permissions ?? []), host])];
  }
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** config.js with this ARIA as the default address. */
export function packagedConfig(source: string, origin: string): string {
  if (!CONFIG_LINE.test(source)) throw new Error("config.js has no DEFAULT_ARIA_URL line.");
  return source.replace(CONFIG_LINE, `export const DEFAULT_ARIA_URL = ${JSON.stringify(origin)};`);
}

export function buildExtensionZip(origin: string, https: boolean, dir = extensionSourceDir()): { zip: Buffer; version: string } {
  const version = extensionVersion(dir);
  if (!version) throw new Error("The extension files are not on this server.");
  const entries: ZipEntry[] = [{ name: `${EXTENSION_FOLDER}/` }];
  const folders = new Set<string>();
  for (const { name, file } of files(dir)) {
    const parent = name.includes("/") ? name.slice(0, name.lastIndexOf("/") + 1) : "";
    if (parent && !folders.has(parent)) {
      folders.add(parent);
      entries.push({ name: `${EXTENSION_FOLDER}/${parent}` });
    }
    let data: Buffer = readFileSync(file);
    if (name === "manifest.json") data = Buffer.from(packagedManifest(data.toString("utf8"), origin, https), "utf8");
    if (name === "config.js") data = Buffer.from(packagedConfig(data.toString("utf8"), origin), "utf8");
    entries.push({ name: `${EXTENSION_FOLDER}/${name}`, data });
  }
  return { zip: zip(entries), version };
}
