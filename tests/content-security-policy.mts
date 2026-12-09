import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NextRequest } from "next/server";
import { newNonce, pageContentSecurityPolicy } from "../src/lib/csp";

/* Pages: a nonce per request, no inline script allowed (pre-audit 2026-12-09). */

const directive = (policy: string, name: string) =>
  policy.split("; ").find((part) => part.startsWith(`${name} `)) ?? "";

test("production page policy allows only nonced scripts", () => {
  const policy = pageContentSecurityPolicy("abc123==", { development: false, https: true });
  const scripts = directive(policy, "script-src");
  assert.equal(scripts, "script-src 'self' 'nonce-abc123==' 'strict-dynamic'");
  assert.ok(!scripts.includes("unsafe-inline") && !scripts.includes("unsafe-eval"));
  assert.equal(directive(policy, "connect-src"), "connect-src 'self' blob:", "the browser talks to this origin only");
  assert.equal(directive(policy, "object-src"), "object-src 'none'");
  assert.equal(directive(policy, "frame-ancestors"), "frame-ancestors 'none'");
  assert.ok(policy.includes("upgrade-insecure-requests"));
  assert.ok(!pageContentSecurityPolicy("n", { development: false, https: false }).includes("upgrade-insecure-requests"));
  assert.ok(directive(pageContentSecurityPolicy("n", { development: true, https: false }), "script-src").includes("'unsafe-eval'"));
});

test("nonces are fresh and unguessable", () => {
  const nonces = new Set(Array.from({ length: 200 }, () => newNonce()));
  assert.equal(nonces.size, 200);
  for (const nonce of nonces) assert.match(nonce, /^[A-Za-z0-9+/]{22}==$/);
});

test("the proxy puts the policy on the page response and on the request Next renders", async () => {
  const { proxy } = await import("../src/proxy.ts");
  const first = await proxy(new NextRequest("http://localhost:3000/campaigns"));
  const second = await proxy(new NextRequest("http://localhost:3000/campaigns"));
  const policy = first.headers.get("content-security-policy") ?? "";
  assert.match(policy, /script-src 'self' 'nonce-[A-Za-z0-9+/]{22}==' 'strict-dynamic'/);
  assert.notEqual(policy, second.headers.get("content-security-policy"), "a new nonce per request");
  assert.equal(first.headers.get("x-middleware-request-content-security-policy"), policy, "forwarded to the renderer");
  const api = await proxy(new NextRequest("http://localhost:3000/api/health"));
  assert.equal(api.headers.get("content-security-policy"), null, "API answers keep next.config's policy");
});

test("pages render per request and next.config no longer allows inline scripts", () => {
  assert.match(readFileSync(new URL("../src/app/layout.tsx", import.meta.url), "utf8"), /await connection\(\);/);
  const config = readFileSync(new URL("../next.config.mjs", import.meta.url), "utf8");
  assert.ok(!config.includes("'unsafe-inline'"));
  assert.match(config, /source: "\/api\/:path\*",\s*headers: \[\{ key: "Content-Security-Policy", value: apiCsp \}\]/);
});
