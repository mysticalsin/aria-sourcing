/* My account (owner 2026-12-08): the signed-in person reads and changes their
 * own profile (name, job title, photo, password); teammates of the same
 * workspace see the photo, nobody else does. */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { NextRequest } from "next/server";
import { fakeSupabase } from "./helpers/fake-supabase.mts";

const url = (p: string) => new URL(`../${p}`, import.meta.url).href;

const workspaceId = crypto.randomUUID();
const otherWorkspace = crypto.randomUUID();
const me = crypto.randomUUID();
const teammate = crypto.randomUUID();
const stranger = crypto.randomUUID();
let caller: { id: string; email: string; workspace: string } | null = { id: me, email: "ada@corp.test", workspace: workspaceId };
let currentPassword = "Old password 2026";

const fake = fakeSupabase({
  rpc: {
    ai_user_spend: (args) => ({ spent_usd: args.p_user_id === me ? "3.25" : 0, quota_usd: args.p_user_id === me ? "10.00" : null }),
    workspace_user_activity: () => [{ user_id: me, ai_usd: 3.25, ai_calls: 4, sourcing_runs: 2, candidates_found: 30, candidates_added: 9, profiles_read: 6, invitations_sent: 3, messages_sent: 1 }],
  },
});
fake.users.set(me, {
  id: me, email: "ada@corp.test", last_sign_in_at: "2026-12-08T08:00:00Z", user_metadata: { full_name: "Ada" },
  app_metadata: { provider: "email", providers: ["email"] },
});
fake.table("profiles").push(
  { id: me, email: "ada@corp.test", full_name: "Ada", workspace_id: workspaceId, role: "member", created_at: "2026-11-01T00:00:00Z" },
  { id: teammate, email: "bo@corp.test", full_name: "Bo", workspace_id: workspaceId, role: "member" },
  { id: stranger, email: "x@other.test", full_name: "X", workspace_id: otherWorkspace, role: "admin" },
);
fake.table("workspaces").push({ id: workspaceId, name: "Corp Workspace" });

const session = {
  auth: { getUser: async () => ({ data: { user: caller ? { id: caller.id, email: caller.email } : null } }) },
  rpc: async () => ({ data: caller?.workspace ?? null, error: null }),
};

mock.module("server-only", { namedExports: {} });
mock.module(url("src/lib/supabase/config.ts"), { namedExports: { supabaseEnabled: true, prodFailClosed: () => null } });
mock.module(url("src/lib/supabase/server.ts"), {
  namedExports: { getServerSupabase: async () => session, getServiceSupabase: () => fake.svc },
});
mock.module(url("src/lib/account/verify-password.ts"), {
  namedExports: { verifyCurrentPassword: async (_email: string, password: string) => password === currentPassword },
});

const accountRoute = await import("../src/app/api/account/route");
const photoRoute = await import("../src/app/api/account/photo/route");
const photoReadRoute = await import("../src/app/api/account/photo/[userId]/route");
const passwordRoute = await import("../src/app/api/account/password/route");
const model = await import("../src/lib/account/model");

const ip = () => ({ "x-forwarded-for": crypto.randomUUID() });
const get = (path: string) => new NextRequest(`http://localhost${path}`, { headers: ip() });
const write = (path: string, method: string, body: BodyInit | null, headers: Record<string, string> = {}, origin = "http://localhost") =>
  new NextRequest(`http://localhost${path}`, { method, headers: { origin, ...ip(), ...headers }, body });
const jsonWrite = (path: string, method: string, body: unknown, origin?: string) =>
  write(path, method, JSON.stringify(body), { "content-type": "application/json" }, origin);
const readPhoto = (userId: string, version = "") =>
  photoReadRoute.GET(get(`/api/account/photo/${userId}${version ? `?v=${encodeURIComponent(version)}` : ""}`), { params: Promise.resolve({ userId }) });

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4]);

test("my account: signed-in only, with this month's AI against my quota and my activity", async () => {
  caller = null;
  assert.equal((await accountRoute.GET(get("/api/account"))).status, 401);
  caller = { id: me, email: "ada@corp.test", workspace: workspaceId };
  const res = await accountRoute.GET(get("/api/account"));
  assert.equal(res.status, 200);
  const { account } = (await res.json()) as { account: Record<string, unknown> & { ai: Record<string, unknown>; activity: Record<string, number> } };
  assert.deepEqual([account.name, account.email, account.role, account.workspace, account.jobTitle], ["Ada", "ada@corp.test", "member", "Corp Workspace", null]);
  assert.deepEqual(account.ai, { monthUsd: 3.25, quotaUsd: 10 });
  assert.equal(account.activity.candidatesAdded, 9);
  assert.equal(account.passwordSignIn, true);
  assert.equal(account.linkedinPaired, false);
});

test("name and job title: cleaned, saved on the profile and the account; same-origin only", async () => {
  const res = await accountRoute.PATCH(jsonWrite("/api/account", "PATCH", { name: "  Ada   Lovelace ", jobTitle: " Talent\tAcquisition  Lead " }));
  assert.equal(res.status, 200);
  const profile = fake.table("profiles").find((p) => p.id === me)!;
  assert.deepEqual([profile.full_name, profile.job_title], ["Ada Lovelace", "Talent Acquisition Lead"]);
  assert.equal(fake.users.get(me)?.user_metadata.full_name, "Ada Lovelace");
  assert.equal(((await res.json()) as { account: { jobTitle: string } }).account.jobTitle, "Talent Acquisition Lead");

  assert.equal((await accountRoute.PATCH(jsonWrite("/api/account", "PATCH", { name: "Ada", jobTitle: "" }))).status, 200);
  assert.equal(fake.table("profiles").find((p) => p.id === me)!.job_title, null, "an empty title clears it");
  assert.equal((await accountRoute.PATCH(jsonWrite("/api/account", "PATCH", { name: "   ", jobTitle: "x" }))).status, 422);
  assert.equal((await accountRoute.PATCH(jsonWrite("/api/account", "PATCH", { name: "Ada", jobTitle: "x".repeat(200) }))).status, 400);
  assert.equal((await accountRoute.PATCH(jsonWrite("/api/account", "PATCH", { name: "Ada", jobTitle: "x", role: "admin" }))).status, 400, "no other field");
  assert.equal((await accountRoute.PATCH(jsonWrite("/api/account", "PATCH", { name: "Evil", jobTitle: "" }, "https://evil.example"))).status, 403);
  assert.equal(fake.table("profiles").find((p) => p.id === me)!.full_name, "Ada");
});

test("photo: the bytes decide the type; teammates see it, other workspaces do not", async () => {
  const put = await photoRoute.PUT(write("/api/account/photo", "PUT", PNG, { "content-type": "image/jpeg" }));
  assert.equal(put.status, 200);
  const { photoVersion } = (await put.json()) as { photoVersion: string };
  assert.equal(fake.table("profiles").find((p) => p.id === me)!.photo_updated_at, photoVersion);
  const stored = fake.table("user_photos").find((r) => r.user_id === me)!;
  assert.equal(stored.content_type, "image/png", "the PNG bytes win over the claimed JPEG");
  assert.match(String(stored.data), /^\\x89504e47/);

  const mine = await readPhoto(me, photoVersion);
  assert.equal(mine.status, 200);
  assert.equal(mine.headers.get("content-type"), "image/png");
  assert.match(mine.headers.get("cache-control") ?? "", /immutable/);
  assert.equal(mine.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(new Uint8Array(await mine.arrayBuffer()), PNG);
  assert.match((await readPhoto(me)).headers.get("cache-control") ?? "", /no-cache/, "an unversioned URL is not kept");

  caller = { id: teammate, email: "bo@corp.test", workspace: workspaceId };
  assert.equal((await readPhoto(me, photoVersion)).status, 200, "a teammate sees it");
  caller = { id: stranger, email: "x@other.test", workspace: otherWorkspace };
  assert.equal((await readPhoto(me, photoVersion)).status, 404, "another workspace does not");
  caller = null;
  assert.equal((await readPhoto(me, photoVersion)).status, 401);
  caller = { id: me, email: "ada@corp.test", workspace: workspaceId };
  assert.equal((await readPhoto("not-a-uuid")).status, 404);

  const html = new TextEncoder().encode("<html><script>alert(1)</script></html>");
  assert.equal((await photoRoute.PUT(write("/api/account/photo", "PUT", html, { "content-type": "image/png" }))).status, 415);
  const gif = new TextEncoder().encode("GIF89a........");
  assert.equal((await photoRoute.PUT(write("/api/account/photo", "PUT", gif))).status, 415);
  const huge = new Uint8Array(model.PHOTO_MAX_BYTES + 1);
  huge.set([0xff, 0xd8, 0xff]);
  assert.equal((await photoRoute.PUT(write("/api/account/photo", "PUT", huge))).status, 413);
  assert.equal((await photoRoute.PUT(write("/api/account/photo", "PUT", PNG, {}, "https://evil.example"))).status, 403);

  assert.equal((await photoRoute.DELETE(write("/api/account/photo", "DELETE", null))).status, 200);
  assert.equal(fake.table("profiles").find((p) => p.id === me)!.photo_updated_at, null);
  assert.equal((await readPhoto(me, photoVersion)).status, 404);
});

test("password: the current one first, then the rules; five tries per 15 minutes", async () => {
  const change = (current: string, next: string) =>
    passwordRoute.POST(jsonWrite("/api/account/password", "POST", { current, next }));
  const wrong = await change("guess", "A brand new secret");
  assert.equal(wrong.status, 403);
  assert.equal((await change(currentPassword, "short")).status, 422);
  assert.equal((await change(currentPassword, currentPassword)).status, 422);
  assert.equal(fake.users.get(me)?.password, undefined, "nothing changed yet");
  const ok = await change(currentPassword, "A brand new secret");
  assert.equal(ok.status, 200);
  assert.equal(fake.users.get(me)?.password, "A brand new secret");
  currentPassword = "A brand new secret";
  assert.equal((await change("guess again", "Another new secret")).status, 403);
  assert.equal((await change(currentPassword, "Another new secret")).status, 429, "the sixth try in 15 minutes waits");
});

test("model rules: image sniffing, crop, text cleaning", () => {
  assert.equal(model.sniffImage(PNG), "image/png");
  assert.equal(model.sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(model.sniffImage(new TextEncoder().encode("RIFF\u0000\u0000\u0000\u0000WEBPVP8 ")), "image/webp");
  assert.equal(model.sniffImage(new TextEncoder().encode("<svg onload=alert(1)>")), null);
  assert.deepEqual(model.centreSquare(400, 300), { x: 50, y: 0, size: 300 });
  assert.deepEqual(model.centreSquare(300, 500), { x: 0, y: 100, size: 300 });
  assert.equal(model.cleanText("  a\n\tb  ", 10), "a b");
  assert.equal(model.cleanText("   ", 10), null);
  assert.equal(model.profileProblem({ name: " ", jobTitle: "" }), "Enter your name.");
  assert.equal(model.profileProblem({ name: "Ada", jobTitle: "x".repeat(81) })?.includes("80"), true);
  assert.equal(model.photoUrl("u-1", "2026-12-08T10:00:00.000Z"), "/api/account/photo/u-1?v=2026-12-08T10%3A00%3A00.000Z");
});
