import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test, { mock } from "node:test";
import { NextRequest } from "next/server";

/* The Supabase session lives in httpOnly cookies only the server reads; the
 * browser holds no Supabase client and no token (pre-audit, 2026-12-09). */

const moduleUrl = (path: string) => new URL(`../${path}`, import.meta.url).href;

let signInReply: { error: { message: string; status?: number } | null } = { error: null };
const signInCalls: { email: string; password: string }[] = [];
mock.module(moduleUrl("src/lib/supabase/server.ts"), {
  namedExports: {
    getServerSupabase: async () => ({
      auth: {
        signInWithPassword: async (credentials: { email: string; password: string }) => {
          signInCalls.push(credentials);
          return signInReply;
        },
      },
    }),
  },
});

const passwordRoute = await import("../src/app/api/auth/password/route.ts");
const workspaceRoute = await import("../src/app/api/workspace/route.ts");
const { SUPABASE_COOKIE_OPTIONS } = await import("../src/lib/supabase/config.ts");

const origin = "http://localhost:3000";
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`${origin}${path}`, {
    method: path.startsWith("/api/workspace") ? "PUT" : "POST",
    headers: { "content-type": "application/json", origin, host: "localhost:3000", "x-forwarded-for": crypto.randomUUID(), ...headers },
    body: JSON.stringify(body),
  });

function files(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

test("session cookies are httpOnly, SameSite=Lax", () => {
  assert.equal(SUPABASE_COOKIE_OPTIONS.httpOnly, true);
  assert.equal(SUPABASE_COOKIE_OPTIONS.sameSite, "lax");
});

test("no browser module holds a Supabase client", () => {
  const offenders = files(new URL("../src", import.meta.url).pathname).filter((path) => {
    const source = readFileSync(path, "utf8");
    return /^\s*["']use client["']/.test(source) && /from ["']@supabase\/(ssr|supabase-js)["']/.test(source.replace(/import type [^;]+;/g, ""));
  });
  assert.deepEqual(offenders, []);
  const workspace = readFileSync(new URL("../src/lib/supabase/workspace.ts", import.meta.url), "utf8");
  assert.ok(!/createBrowserClient|createClient\(/.test(workspace));
});

test("password sign-in runs on the server and answers codes, never GoTrue's text", async () => {
  signInReply = { error: null };
  const ok = await passwordRoute.POST(post("/api/auth/password", { email: "Ana@Example.test", password: "correct horse" }));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true });
  assert.deepEqual(signInCalls.at(-1), { email: "ana@example.test", password: "correct horse" });
  assert.equal(ok.headers.get("cache-control"), "no-store");

  signInReply = { error: { message: "Invalid login credentials", status: 400 } };
  const wrong = await passwordRoute.POST(post("/api/auth/password", { email: "ana@example.test", password: "nope" }));
  assert.equal(wrong.status, 401);
  assert.deepEqual(await wrong.json(), { ok: false, error: "invalid_credentials" });

  signInReply = { error: { message: "upstream exploded: internal detail", status: 502 } };
  const down = await passwordRoute.POST(post("/api/auth/password", { email: "ana@example.test", password: "x" }));
  assert.equal(down.status, 503);
  assert.ok(!JSON.stringify(await down.json()).includes("internal detail"));
});

test("sign-in and workspace writes refuse another origin", async () => {
  const calls = signInCalls.length;
  const cross = await passwordRoute.POST(post("/api/auth/password", { email: "ana@example.test", password: "x" }, { origin: "https://evil.example" }));
  assert.equal(cross.status, 403);
  assert.equal(signInCalls.length, calls, "no sign-in attempted");
  const form = await passwordRoute.POST(new NextRequest(`${origin}/api/auth/password`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin, host: "localhost:3000" }, body: "email=a&password=b",
  }));
  assert.equal(form.status, 415);
  const save = await workspaceRoute.PUT(post("/api/workspace", { workspaceId: crypto.randomUUID(), state: {}, expectedUpdatedAt: null }, { origin: "https://evil.example" }));
  assert.equal(save.status, 403);
});

test("password sign-in is throttled per account", async () => {
  signInReply = { error: { message: "Invalid login credentials", status: 400 } };
  const statuses: number[] = [];
  for (let i = 0; i < 11; i += 1) {
    statuses.push((await passwordRoute.POST(post("/api/auth/password", { email: "target@example.test", password: `guess-${i}` }))).status);
  }
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401));
  assert.equal(statuses[10], 429);
});
