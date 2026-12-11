/* Users page and invitations (.scratch/users-admin/spec.md): who may call the
 * routes, what creating a user writes, the last-admin rule, quotas, and the
 * single-use invitation link that sets a password. */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { NextRequest } from "next/server";
import { fakeSupabase } from "./helpers/fake-supabase.mts";

const url = (p: string) => new URL(`../${p}`, import.meta.url).href;

const workspaceId = crypto.randomUUID();
const otherWorkspace = crypto.randomUUID();
const adminId = crypto.randomUUID();
let caller: { id: string; role: string } | null = { id: adminId, role: "admin" };
let lastAdminAnswer = "ok";

const fake = fakeSupabase({
  rpc: {
    set_workspace_member_role: (args) => {
      if (args.p_workspace_id !== workspaceId) return "not_found";
      const profile = fake.table("profiles").find((p) => p.id === args.p_user_id && p.workspace_id === workspaceId);
      if (!profile) return "not_found";
      const admins = fake.table("profiles").filter((p) => p.workspace_id === workspaceId && p.role === "admin").length;
      if (profile.role === "admin" && args.p_role !== "admin" && admins <= 1) return "last_admin";
      profile.role = args.p_role;
      return lastAdminAnswer;
    },
    workspace_user_activity: () => fake.table("profiles").filter((p) => p.workspace_id === workspaceId).map((p) => ({
      user_id: p.id, ai_usd: "1.25", ai_calls: 3, sourcing_runs: 2, candidates_found: 40, candidates_added: 12,
      profiles_read: 5, invitations_sent: 4, messages_sent: 1,
    })),
  },
});
fake.users.set(adminId, { id: adminId, email: "admin@corp.test", last_sign_in_at: "2026-12-01T09:00:00Z", user_metadata: { full_name: "Ada Admin" } });
fake.table("profiles").push({ id: adminId, email: "admin@corp.test", full_name: "Ada Admin", workspace_id: workspaceId, role: "admin", created_at: "2026-11-01T00:00:00Z" });
fake.table("workspaces").push({ id: workspaceId, name: "Corp Workspace" });

const session = {
  auth: { getUser: async () => ({ data: { user: caller ? { id: caller.id } : null } }) },
  rpc: async (name: string) => ({ data: name === "current_profile_role" ? caller?.role : workspaceId, error: null }),
};

mock.module("server-only", { namedExports: {} });
mock.module(url("src/lib/supabase/config.ts"), {
  namedExports: { supabaseEnabled: true, prodFailClosed: () => null, ALLOWED_EMAIL_DOMAIN: "" },
});
mock.module(url("src/lib/supabase/server.ts"), {
  namedExports: { getServerSupabase: async () => session, getServiceSupabase: () => fake.svc },
});

const usersRoute = await import("../src/app/api/admin/users/route");
const inviteRoute = await import("../src/app/api/auth/invite/route");
const model = await import("../src/lib/users/model");
const server = await import("../src/lib/users/server");

const post = (path: string, body: unknown, origin = "http://localhost") =>
  new NextRequest(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, "x-forwarded-for": crypto.randomUUID() },
    body: JSON.stringify(body),
  });
const get = (path: string) => new NextRequest(`http://localhost${path}`, { headers: { "x-forwarded-for": crypto.randomUUID() } });

async function createUser(email: string, extra: Record<string, unknown> = {}) {
  const res = await usersRoute.POST(post("/api/admin/users", { action: "create", email, name: "", role: "member", quotaUsd: 10, ...extra }));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

test("only a signed-in admin reaches the Users routes; writes must be same-origin", async () => {
  caller = null;
  assert.equal((await usersRoute.GET(get("/api/admin/users"))).status, 401);
  caller = { id: adminId, role: "member" };
  assert.equal((await usersRoute.GET(get("/api/admin/users"))).status, 403);
  assert.equal((await usersRoute.POST(post("/api/admin/users", { action: "quota", userId: adminId, quotaUsd: 1 }))).status, 403);
  caller = { id: adminId, role: "admin" };
  const crossSite = await usersRoute.POST(post("/api/admin/users", { action: "quota", userId: adminId, quotaUsd: 1 }, "https://evil.example"));
  assert.equal(crossSite.status, 403);
  assert.equal(fake.table("user_ai_quotas").length, 0, "nothing written by refused calls");
});

test("creating a user writes the account, the profile in the admin's workspace, the quota and a hashed invitation", async () => {
  const { status, body } = await createUser("New.Person@Corp.test", { name: "New Person", quotaUsd: 7.5 });
  assert.equal(status, 201);
  assert.match(String(body.token), model.INVITATION_TOKEN);
  const userId = String(body.userId);
  const profile = fake.table("profiles").find((p) => p.id === userId);
  assert.deepEqual([profile?.email, profile?.workspace_id, profile?.role, profile?.full_name], ["new.person@corp.test", workspaceId, "member", "New Person"]);
  assert.equal(fake.table("user_ai_quotas").find((q) => q.user_id === userId)?.monthly_usd, 7.5);
  const invitation = fake.table("user_invitations").find((i) => i.user_id === userId)!;
  assert.equal(invitation.token_hash, server.hashInvitationToken(String(body.token)));
  assert.ok(!JSON.stringify(fake.tables).includes(String(body.token)), "the token itself is never stored");
  const days = (Date.parse(String(invitation.expires_at)) - Date.parse(String(invitation.created_at))) / 86_400_000;
  assert.equal(days, model.INVITATION_DAYS);

  const again = await createUser("new.person@corp.test");
  assert.equal(again.status, 409);
});

test("the list shows status, quota, this month's AI spend and activity", async () => {
  const res = await usersRoute.GET(get("/api/admin/users?period=month"));
  assert.equal(res.status, 200);
  const report = (await res.json()) as { users: Array<Record<string, unknown> & { activity: Record<string, number> }> };
  const me = report.users[0];
  assert.equal(me.isSelf, true);
  assert.equal(me.status, "active");
  const invited = report.users.find((u) => u.email === "new.person@corp.test")!;
  assert.equal(invited.status, "invited");
  assert.equal(invited.quotaUsd, 7.5);
  assert.equal(invited.monthAiUsd, 1.25);
  assert.equal(invited.activity.candidatesAdded, 12);
  assert.equal(invited.activity.invitationsSent, 4);
});

test("role changes go through the serialized SQL function; the last admin stays", async () => {
  const member = fake.table("profiles").find((p) => p.email === "new.person@corp.test")!;
  const promote = await usersRoute.POST(post("/api/admin/users", { action: "role", userId: member.id, role: "admin" }));
  assert.equal(promote.status, 200);
  const demoteBoth = async (id: unknown) => usersRoute.POST(post("/api/admin/users", { action: "role", userId: id, role: "viewer" }));
  assert.equal((await demoteBoth(member.id)).status, 200);
  const last = await demoteBoth(adminId);
  assert.equal(last.status, 409);
  assert.match(((await last.json()) as { error: string }).error, /at least one admin/);
  const stranger = await usersRoute.POST(post("/api/admin/users", { action: "role", userId: crypto.randomUUID(), role: "member" }));
  assert.equal(stranger.status, 404);
  member.role = "member";
});

test("quotas: set, clear (no limit), and refused outside the workspace or out of range", async () => {
  const member = fake.table("profiles").find((p) => p.email === "new.person@corp.test")!;
  const set = (quotaUsd: unknown, userId = member.id) => usersRoute.POST(post("/api/admin/users", { action: "quota", userId, quotaUsd }));
  assert.equal((await set(25)).status, 200);
  assert.equal(fake.table("user_ai_quotas").find((q) => q.user_id === member.id)?.monthly_usd, 25);
  assert.equal((await set(null)).status, 200);
  assert.equal(fake.table("user_ai_quotas").find((q) => q.user_id === member.id), undefined);
  assert.equal((await set(-1)).status, 400);
  assert.equal((await set(1.234)).status, 400);
  const outsider = crypto.randomUUID();
  fake.table("profiles").push({ id: outsider, email: "x@other.test", workspace_id: otherWorkspace, role: "member" });
  assert.equal((await set(5, outsider)).status, 404);
});

test("an invitation link sets the password once, then is spent", async () => {
  const { body } = await createUser("invitee@corp.test");
  const token = String(body.token);
  const check = await inviteRoute.POST(post("/api/auth/invite", { action: "check", token }));
  const checked = (await check.json()) as Record<string, unknown>;
  assert.deepEqual([checked.status, checked.email, checked.workspace], ["valid", "invitee@corp.test", "Corp Workspace"]);

  const short = await inviteRoute.POST(post("/api/auth/invite", { action: "accept", token, password: "short" }));
  assert.equal(short.status, 422);
  const weak = await inviteRoute.POST(post("/api/auth/invite", { action: "accept", token, password: "password123456" }));
  assert.equal(weak.status, 422, "GoTrue refused it");
  const invitation = fake.table("user_invitations").find((i) => i.token_hash === server.hashInvitationToken(token))!;
  assert.equal(invitation.accepted_at ?? null, null, "a refused password releases the link");

  const ok = await inviteRoute.POST(post("/api/auth/invite", { action: "accept", token, password: "A long enough secret" }));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true, email: "invitee@corp.test", role: "member" });
  assert.equal(fake.users.get(String(body.userId))?.password, "A long enough secret");
  const reused = await inviteRoute.POST(post("/api/auth/invite", { action: "accept", token, password: "Another long secret" }));
  assert.equal(reused.status, 410);
  const status = (await (await inviteRoute.POST(post("/api/auth/invite", { action: "check", token }))).json()) as Record<string, unknown>;
  assert.equal(status.status, "used");
  assert.equal(status.email, undefined, "a spent link says nothing about the account");
});

test("a new link replaces the old one; no link or removal for someone who already signed in", async () => {
  const { body } = await createUser("late@corp.test");
  const first = String(body.token);
  const again = await usersRoute.POST(post("/api/admin/users", { action: "invite", userId: body.userId }));
  assert.equal(again.status, 200);
  const second = String(((await again.json()) as { token: string }).token);
  const old = (await (await inviteRoute.POST(post("/api/auth/invite", { action: "check", token: first }))).json()) as { status: string };
  assert.equal(old.status, "used");
  const fresh = (await (await inviteRoute.POST(post("/api/auth/invite", { action: "check", token: second }))).json()) as { status: string };
  assert.equal(fresh.status, "valid");

  fake.users.get(String(body.userId))!.last_sign_in_at = "2026-12-08T10:00:00Z";
  assert.equal((await usersRoute.POST(post("/api/admin/users", { action: "invite", userId: body.userId }))).status, 409);
  assert.equal((await usersRoute.POST(post("/api/admin/users", { action: "cancel", userId: body.userId }))).status, 409);
  const accept = await inviteRoute.POST(post("/api/auth/invite", { action: "accept", token: second, password: "A long enough secret" }));
  assert.equal(accept.status, 409, "an active account is not taken over through an old link");
});

test("cancelling a pending invitation deletes the never-used account; never your own", async () => {
  const { body } = await createUser("typo@corp.tset");
  const res = await usersRoute.POST(post("/api/admin/users", { action: "cancel", userId: body.userId }));
  assert.equal(res.status, 200);
  assert.equal(fake.users.has(String(body.userId)), false);
  assert.equal(fake.table("profiles").some((p) => p.id === body.userId), false);
  assert.equal((await usersRoute.POST(post("/api/admin/users", { action: "cancel", userId: adminId }))).status, 409);
});

test("expired and unknown links are refused", async () => {
  const { body } = await createUser("expired@corp.test");
  const row = fake.table("user_invitations").find((i) => i.user_id === body.userId)!;
  row.expires_at = "2020-01-01T00:00:00.000Z";
  const check = (await (await inviteRoute.POST(post("/api/auth/invite", { action: "check", token: body.token }))).json()) as { status: string };
  assert.equal(check.status, "expired");
  const accept = await inviteRoute.POST(post("/api/auth/invite", { action: "accept", token: body.token, password: "A long enough secret" }));
  assert.equal(accept.status, 410);
  const unknown = (await (await inviteRoute.POST(post("/api/auth/invite", { action: "check", token: server.newInvitationToken().token }))).json()) as { status: string };
  assert.equal(unknown.status, "unknown");
  assert.equal((await inviteRoute.POST(post("/api/auth/invite", { action: "check", token: "aria_inv_short" }))).status, 400);
  assert.equal((await inviteRoute.POST(post("/api/auth/invite", { action: "check", token: body.token }, "https://evil.example"))).status, 403);
});

test("model rules: status, quota input, password, link fragment", () => {
  const now = new Date("2026-12-08T12:00:00Z");
  assert.equal(model.userStatus({ lastSignInAt: "2026-12-01", invitationAccepted: false, pendingInvitationExpiresAt: null, now }), "active");
  assert.equal(model.userStatus({ lastSignInAt: null, invitationAccepted: true, pendingInvitationExpiresAt: null, now }), "active");
  assert.equal(model.userStatus({ lastSignInAt: null, invitationAccepted: false, pendingInvitationExpiresAt: "2026-12-10T00:00:00Z", now }), "invited");
  assert.equal(model.userStatus({ lastSignInAt: null, invitationAccepted: false, pendingInvitationExpiresAt: "2026-12-01T00:00:00Z", now }), "expired");

  assert.deepEqual(model.parseQuotaInput(""), { ok: true, value: null });
  assert.deepEqual(model.parseQuotaInput(" $7,50 "), { ok: true, value: 7.5 });
  assert.deepEqual(model.parseQuotaInput("0"), { ok: true, value: 0 });
  assert.equal(model.parseQuotaInput("ten").ok, false);
  assert.equal(model.parseQuotaInput("20000").ok, false);

  assert.equal(model.passwordProblem("short"), "Use at least 10 characters.");
  assert.match(model.passwordProblem("jane.doe-2026!", "jane.doe@corp.test") ?? "", /email/);
  assert.equal(model.passwordProblem("correct horse battery"), null);

  const token = server.newInvitationToken().token;
  const link = model.invitationLink("https://aria.corp.test/", token);
  assert.equal(link, `https://aria.corp.test/auth/invite#token=${token}`);
  assert.equal(model.tokenFromHash(new URL(link).hash), token);
  assert.equal(model.tokenFromHash("#token=aria_inv_bad"), null);
  // An admin on localhost hands out the shared address when the build knows it (POC, shift 484).
  assert.equal(model.invitationOrigin("http://localhost:3010", "https://aria.corp.test"), "https://aria.corp.test");
  assert.equal(model.invitationOrigin("https://aria.corp.test", "https://other.corp.test"), "https://aria.corp.test");
  assert.equal(model.invitationOrigin("http://localhost:3010", "http://localhost:3010"), "http://localhost:3010");
  assert.equal(model.invitationOrigin("http://127.0.0.1:3000", undefined), "http://127.0.0.1:3000");
  assert.equal(model.invitationOrigin("http://[::1]:3010", "https://aria.corp.test"), "https://aria.corp.test");
  assert.equal(model.invitationOrigin("http://localhost:3010", "https://aria.corp.test/app"), "https://aria.corp.test");
  assert.equal(model.invitationOrigin("http://localhost:3010", "  https://aria.corp.test  "), "https://aria.corp.test");
  assert.equal(model.invitationOrigin("http://localhost:3010", "not-a-url"), "http://localhost:3010");
  assert.equal(model.isLoopbackOrigin("http://localhost:3010"), true);
  assert.equal(model.isLoopbackOrigin("http://[::1]:3010"), true);
  assert.equal(model.isLoopbackOrigin("https://aria.corp.test"), false);
  assert.equal(server.emailDomainAllowed("a@corp.test", "corp.test"), true);
  assert.equal(server.emailDomainAllowed("a@evilcorp.test", "corp.test"), false);
  assert.equal(server.emailDomainAllowed("a@anything.test", ""), true);
});

test("the Team table: search, filter, sort and wording", () => {
  const now = new Date("2026-12-08T12:00:00Z");
  const user = (name: string, extra: Partial<import("../src/lib/users/model").WorkspaceUser> = {}) => ({
    id: crypto.randomUUID(), email: `${name.toLowerCase().replace(/\s+/g, ".")}@corp.test`, name, jobTitle: null, photoVersion: null, role: "member" as const,
    status: "active" as const, createdAt: null, lastSignInAt: null, invitationExpiresAt: null, quotaUsd: null, monthAiUsd: 0,
    activity: { ...model.EMPTY_ACTIVITY }, linkedinPaired: false, isSelf: false, ...extra,
  });
  const users = [
    user("Zoé Martin", { monthAiUsd: 4, lastSignInAt: "2026-12-08T09:00:00Z", activity: { ...model.EMPTY_ACTIVITY, candidatesAdded: 3 } }),
    user("Ada Admin", { role: "admin", monthAiUsd: 9, lastSignInAt: "2026-12-01T09:00:00Z" }),
    user("Ines Invitee", { status: "invited", invitationExpiresAt: "2026-12-14T12:00:00Z" }),
    user("Old Link", { status: "expired" }),
  ];
  const names = (view: Partial<Parameters<typeof model.visibleUsers>[1]>) =>
    model.visibleUsers(users, { query: "", filter: "all", sort: "name", direction: "asc", ...view }).map((u) => u.name);
  assert.deepEqual(names({}), ["Ada Admin", "Ines Invitee", "Old Link", "Zoé Martin"]);
  assert.deepEqual(names({ query: "zoe" }), ["Zoé Martin"], "accents ignored");
  assert.deepEqual(names({ query: "INVITEE@" }), ["Ines Invitee"], "email searched");
  assert.deepEqual(names({ filter: "invited" }), ["Ines Invitee", "Old Link"], "expired links count as not signed in");
  assert.deepEqual(names({ filter: "active", sort: "ai", direction: "desc" }), ["Ada Admin", "Zoé Martin"]);
  assert.deepEqual(names({ sort: "lastSignIn", direction: "desc" }), ["Zoé Martin", "Ada Admin", "Ines Invitee", "Old Link"], "never signed in last");
  assert.deepEqual(names({ sort: "sourced", direction: "desc" })[0], "Zoé Martin");
  assert.deepEqual(model.filterCounts(users), { all: 4, active: 2, invited: 2 });
  assert.equal(model.isSoleAdmin(users, users[1]), true);
  assert.equal(model.isSoleAdmin([...users, user("Bo Admin", { role: "admin" })], users[1]), false);

  assert.equal(model.relativeTime(null, now), "Never");
  assert.equal(model.relativeTime("2026-12-08T11:59:40Z", now), "Just now");
  assert.equal(model.relativeTime("2026-12-08T11:48:00Z", now), "12 min ago");
  assert.equal(model.relativeTime("2026-12-08T09:00:00Z", now), "3 h ago");
  assert.equal(model.relativeTime("2026-12-07T10:00:00Z", now), "Yesterday");
  assert.equal(model.relativeTime("2026-12-04T12:00:00Z", now), "4 days ago");
  assert.equal(model.relativeTime("2026-11-20T12:00:00Z", now), "20 Nov");
  assert.equal(model.expiresIn("2026-12-14T12:00:00Z", now), "expires in 6 days");
  assert.equal(model.expiresIn("2026-12-08T20:00:00Z", now), "expires within a day");
  assert.equal(model.expiresIn("2026-12-01T00:00:00Z", now), "expired");

  assert.deepEqual(model.quotaMeter(3, null), { ratio: 0, tone: "electric", note: "No personal limit" });
  assert.deepEqual(model.quotaMeter(2, 10), { ratio: 0.2, tone: "success", note: "$8.00 left" });
  assert.equal(model.quotaMeter(8.5, 10).tone, "warning");
  assert.deepEqual(model.quotaMeter(12, 10), { ratio: 1, tone: "danger", note: "Used up: AI calls refused" });
  assert.equal(model.quotaMeter(0, 0).tone, "danger");
  assert.equal(model.initials("Ines Invitee", "x@y.z"), "II");
  assert.equal(model.initials("jean-paul.sartre", "x@y.z"), "JS");
  assert.equal(model.initials("", "ada@corp.test"), "AD");
});

test("the Users entry is in the navigation for admins only", async () => {
  const { navItemsFor, searchPagesFor } = await import("../src/components/app/nav");
  assert.ok(navItemsFor("admin").some((n) => n.href === "/users"));
  assert.ok(!navItemsFor("member").some((n) => n.href === "/users"));
  assert.ok(!navItemsFor("viewer").some((n) => n.href === "/users"));
  assert.ok(!searchPagesFor("member").some((n) => n.href === "/users"));
  assert.ok(searchPagesFor("admin").some((n) => n.href === "/users"));
});
