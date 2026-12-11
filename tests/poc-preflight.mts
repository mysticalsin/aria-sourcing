/* ============================================================================
   tests/poc-preflight.mts
   Area: POC env checker (scripts/poc-preflight.mjs).

   The 8-recruiter preflight must FAIL undersized AI budgets and a missing
   encryption key, WARN on loopback / http app URLs, and never print a secret
   value — only whether the setting is present, plus numeric budget figures.
   ========================================================================== */

import assert from "node:assert/strict";
import test from "node:test";
import { evaluate, parseEnvFile, RUN_USD } from "../scripts/poc-preflight.mjs";

test("parseEnvFile keeps quoted values, strips comments, and skips junk", () => {
  const env = parseEnvFile([
    "# ignore me",
    "",
    "export DATA_ENCRYPTION_KEY=plain-key",
    "ARIA_APP_URL = https://aria.corp.test",
    "QUOTED=\"keep # hash\"",
    "SINGLE='quoted'",
    "TRAILING=bare  # comment",
    "=novalue",
    "1INVALID=no",
    "LATER=first",
    "LATER=second",
  ].join("\n")) as Record<string, string | undefined>;
  assert.equal(env.DATA_ENCRYPTION_KEY, "plain-key");
  assert.equal(env.ARIA_APP_URL, "https://aria.corp.test");
  assert.equal(env.QUOTED, "keep # hash");
  assert.equal(env.SINGLE, "quoted");
  assert.equal(env.TRAILING, "bare");
  assert.equal(env["1INVALID"], undefined);
  assert.equal(env.LATER, "second");
  assert.equal(Object.hasOwn(env, ""), false);
});

test("evaluate FAILs the default 8-user budgets and a missing encryption key", () => {
  const findings = evaluate({}, 8);
  const bySetting = Object.fromEntries(findings.map((f) => [f.setting, f]));
  assert.equal(bySetting.AI_DAILY_BUDGET_USD.level, "FAIL");
  assert.equal(bySetting.AI_MONTHLY_BUDGET_USD.level, "FAIL");
  assert.match(bySetting.AI_DAILY_BUDGET_USD.message, /\$6\/day/);
  assert.match(bySetting.AI_DAILY_BUDGET_USD.message, /\$15/);
  assert.match(bySetting.AI_MONTHLY_BUDGET_USD.message, /\$254/);
  assert.equal(bySetting.DATA_ENCRYPTION_KEY.level, "FAIL");
  assert.match(bySetting.DATA_ENCRYPTION_KEY.message, /missing/);
  assert.equal(bySetting.GITHUB_TOKEN.level, "WARN");
  assert.equal(bySetting.STACKEXCHANGE_KEY.level, "WARN");
  assert.equal(bySetting.ARIA_APP_URL.level, "WARN");
  assert.match(bySetting.ARIA_APP_URL.message, /not set/);
  assert.equal(bySetting.LINKEDIN_BRIDGE_ENABLED.level, "WARN");
  assert.equal(bySetting.TRUSTED_PROXY_HOPS.level, "OK");
  assert.equal(RUN_USD, 0.4);
});

test("evaluate OKs sized budgets, shared HTTPS, and set keys without printing them", () => {
  const secret = "super-secret-key-value-xyz";
  const github = "ghp_secretvalue1234567890";
  const findings = evaluate({
    AI_DAILY_BUDGET_USD: "20",
    AI_MONTHLY_BUDGET_USD: "300",
    ARIA_APP_URL: "https://aria.corp.test",
    DATA_ENCRYPTION_KEY: secret,
    GITHUB_TOKEN: github,
    STACKEXCHANGE_KEY: "stack-secret",
    LINKEDIN_BRIDGE_ENABLED: "true",
    AGENTS_ENABLED: "true",
    AGENTS_LINKEDIN_ALLOWLIST: "https://www.linkedin.com/in/only-this",
    TRUSTED_PROXY_HOPS: "2",
  }, 8);
  const bySetting = Object.fromEntries(findings.map((f) => [f.setting, f]));
  assert.equal(bySetting.AI_DAILY_BUDGET_USD.level, "OK");
  assert.equal(bySetting.AI_MONTHLY_BUDGET_USD.level, "OK");
  assert.equal(bySetting.ARIA_APP_URL.level, "OK");
  assert.equal(bySetting.DATA_ENCRYPTION_KEY.level, "OK");
  assert.equal(bySetting.GITHUB_TOKEN.level, "OK");
  assert.equal(bySetting.STACKEXCHANGE_KEY.level, "OK");
  assert.equal(bySetting.LINKEDIN_BRIDGE_ENABLED.level, "OK");
  assert.equal(bySetting.AGENTS_LINKEDIN_ALLOWLIST.level, "WARN");
  assert.match(bySetting.TRUSTED_PROXY_HOPS.message, /^2:/);
  const dumped = JSON.stringify(findings);
  assert.equal(dumped.includes(secret), false);
  assert.equal(dumped.includes(github), false);
  assert.equal(dumped.includes("stack-secret"), false);
  assert.equal(dumped.includes("only-this"), false);
});

test("evaluate WARNs loopback, IPv6, http, and a malformed app URL", () => {
  assert.equal(evaluate({ ARIA_APP_URL: "http://localhost:3010" }).find((f) => f.setting === "ARIA_APP_URL")?.level, "WARN");
  assert.match(
    evaluate({ ARIA_APP_URL: "http://[::1]:3010" }).find((f) => f.setting === "ARIA_APP_URL")?.message ?? "",
    /localhost/,
  );
  assert.match(
    evaluate({ ARIA_APP_URL: "http://aria.corp.test" }).find((f) => f.setting === "ARIA_APP_URL")?.message ?? "",
    /plain http/,
  );
  assert.match(
    evaluate({ ARIA_APP_URL: "not-a-url" }).find((f) => f.setting === "ARIA_APP_URL")?.message ?? "",
    /localhost/,
  );
  assert.equal(
    evaluate({ NEXT_PUBLIC_APP_URL: "https://aria.corp.test" }).find((f) => f.setting === "ARIA_APP_URL")?.level,
    "OK",
  );
  assert.equal(
    evaluate({ LINKEDIN_BRIDGE_ENABLED: "true", AGENTS_ENABLED: "true" })
      .find((f) => f.setting === "AGENTS_LINKEDIN_ALLOWLIST")?.level,
    "OK",
  );
});
