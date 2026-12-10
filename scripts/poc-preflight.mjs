#!/usr/bin/env node
/* ============================================================================
   POC preflight: are this deployment's settings sized for a team?

   node scripts/poc-preflight.mjs [--users 8] [--env-file .env] [--env-file .env.app]

   Reads the env files given (default: .env and .env.app when present) over
   the current environment and reports, per setting, OK / WARN / FAIL. It
   never prints a value: only whether it is set and, for numbers, the figure.
   Exit code 1 when a FAIL is found. docs/runbooks/poc-8-users.md explains
   each line.
   ========================================================================== */

import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** One LinkedIn web search run (Sonnet 5.5, shift 483 measure) in USD. */
export const RUN_USD = 0.4;
/** Expected runs per active recruiter per day, and working days per month. */
const RUNS_PER_DAY = 3;
const WORK_DAYS = 22;

export function parseEnvFile(text) {
  const env = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) continue;
    let value = match[2];
    if (/^".*"$|^'.*'$/.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "");
    env[match[1]] = value;
  }
  return env;
}

const isLoopback = (value) => {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(value).hostname);
  } catch {
    return true;
  }
};
const number = (value, fallback) => {
  const n = Number(value);
  return value !== undefined && String(value).trim() !== "" && Number.isFinite(n) ? n : fallback;
};

/** The checks, pure: env in, findings out. */
export function evaluate(env, users = 8) {
  const findings = [];
  const add = (level, setting, message) => findings.push({ level, setting, message });

  const daily = number(env.AI_DAILY_BUDGET_USD, 6);
  const monthly = number(env.AI_MONTHLY_BUDGET_USD, 30);
  const needDaily = Math.ceil(users * RUNS_PER_DAY * RUN_USD * 1.5);
  const needMonthly = Math.ceil(users * RUNS_PER_DAY * RUN_USD * WORK_DAYS * 1.2);
  const runsPerDay = Math.floor(daily / RUN_USD);
  add(daily >= needDaily ? "OK" : "FAIL", "AI_DAILY_BUDGET_USD",
    `$${daily}/day = about ${runsPerDay} LinkedIn searches a day for the whole server; ${users} recruiters need about $${needDaily}.`);
  add(monthly >= needMonthly ? "OK" : "FAIL", "AI_MONTHLY_BUDGET_USD",
    `$${monthly}/month; ${users} recruiters at ${RUNS_PER_DAY} searches a day need about $${needMonthly}. Also set the same hard limit on the Anthropic workspace.`);

  const appUrl = env.ARIA_APP_URL || env.NEXT_PUBLIC_APP_URL || "";
  if (!appUrl) add("WARN", "ARIA_APP_URL", "not set: invitation links and OAuth redirects use the admin's browser address.");
  else if (isLoopback(appUrl)) add("WARN", "ARIA_APP_URL", "points to this computer (localhost): teammates cannot open it, invitation links will not work for them.");
  else if (!appUrl.startsWith("https://")) add("WARN", "ARIA_APP_URL", "plain http: session cookies are not marked Secure; use HTTPS for a team.");
  else add("OK", "ARIA_APP_URL", "shared HTTPS address set.");

  add(env.DATA_ENCRYPTION_KEY ? "OK" : "FAIL", "DATA_ENCRYPTION_KEY",
    env.DATA_ENCRYPTION_KEY ? "set (back it up with the database)." : "missing: provider keys cannot be saved in Settings.");
  add(env.GITHUB_TOKEN ? "OK" : "WARN", "GITHUB_TOKEN",
    env.GITHUB_TOKEN ? "set (5,000 GitHub requests an hour)." : "missing: GitHub sourcing is limited to 60 requests an hour for the whole server.");
  add(env.STACKEXCHANGE_KEY ? "OK" : "WARN", "STACKEXCHANGE_KEY",
    env.STACKEXCHANGE_KEY ? "set." : "missing: Stack Overflow allows 300 requests a day per server address (about 40 runs).");

  if (env.LINKEDIN_BRIDGE_ENABLED === "true") {
    add("OK", "LINKEDIN_BRIDGE_ENABLED", "on: each recruiter pairs their own LinkedIn in Chrome (extension).");
    const allowlist = (env.AGENTS_LINKEDIN_ALLOWLIST ?? "").trim();
    if (env.AGENTS_ENABLED === "true") {
      add(allowlist ? "WARN" : "OK", "AGENTS_LINKEDIN_ALLOWLIST", allowlist
        ? "set: Autopilot contacts automatically ONLY these profiles; drafts for approval are not limited."
        : "empty: an admin's Autopilot in automatic mode may contact any candidate.");
    }
  } else {
    add("WARN", "LINKEDIN_BRIDGE_ENABLED", "off: no full profile reads or LinkedIn sends from ARIA.");
  }

  const hops = number(env.TRUSTED_PROXY_HOPS, 1);
  add("OK", "TRUSTED_PROXY_HOPS", `${hops}: rate limits read the client address ${hops} proxy hop(s) from the right of X-Forwarded-For. Set it to the number of proxies in front of the app.`);
  return findings;
}

function main(argv) {
  let users = 8;
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--users") users = Math.max(1, Number(argv[++i]) || 8);
    else if (argv[i] === "--env-file") files.push(argv[++i]);
  }
  if (!files.length) files.push(...[".env", ".env.app"].filter((name) => existsSync(name)));
  const env = { ...process.env };
  for (const file of files) Object.assign(env, parseEnvFile(readFileSync(file, "utf8")));

  console.log(`ARIA POC preflight for ${users} users (${files.length ? files.join(", ") : "process environment only"})\n`);
  const findings = evaluate(env, users);
  for (const { level, setting, message } of findings) console.log(`${level.padEnd(4)}  ${setting}: ${message}`);
  const failed = findings.filter((f) => f.level === "FAIL").length;
  const warned = findings.filter((f) => f.level === "WARN").length;
  console.log(`\n${failed} to fix, ${warned} to review. See docs/runbooks/poc-8-users.md.`);
  return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main(process.argv.slice(2));
}
