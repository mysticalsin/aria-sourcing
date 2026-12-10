import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import test, { mock } from "node:test";
import { NextRequest } from "next/server";

/* Big workspace saves are gzipped by the browser (POC with 8 users, shift
 * 484): /api/workspace inflates them under a size cap and refuses anything
 * else than gzip or plain JSON. */

const moduleUrl = (path: string) => new URL(`../${path}`, import.meta.url).href;

const saved: unknown[] = [];
mock.module(moduleUrl("src/lib/supabase/server.ts"), {
  namedExports: { getServerSupabase: async () => ({ fake: true }) },
});
mock.module(moduleUrl("src/lib/supabase/workspace-data.ts"), {
  namedExports: {
    loadRemoteState: async () => ({ status: "signed_out" }),
    saveRemoteState: async (_client: unknown, _workspaceId: string, state: unknown) => {
      saved.push(state);
      return { ok: true, updatedAt: "2026-12-10T10:00:00.000001+00:00" };
    },
  },
});

const route = await import("../src/app/api/workspace/route.ts");

const origin = "http://localhost:3000";
const workspaceId = "00000000-0000-4000-8000-000000000001";
const put = (body: BodyInit, headers: Record<string, string> = {}) =>
  new NextRequest(`${origin}/api/workspace`, {
    method: "PUT",
    headers: { "content-type": "application/json", origin, host: "localhost:3000", ...headers },
    body,
  });
const payload = (candidates: number) =>
  JSON.stringify({
    workspaceId,
    expectedUpdatedAt: "2026-12-10T09:59:00.000001+00:00",
    state: { candidates: Array.from({ length: candidates }, (_, i) => ({ id: `c-${i}`, name: `Candidate ${i}`, notes: "x".repeat(200) })) },
  });

test("a gzipped save is inflated and stored", async () => {
  const body = payload(500);
  const res = await route.PUT(put(gzipSync(body), { "content-encoding": "gzip" }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, updatedAt: "2026-12-10T10:00:00.000001+00:00" });
  assert.deepEqual(saved.at(-1), JSON.parse(body).state);
});

test("a plain JSON save still works", async () => {
  const res = await route.PUT(put(payload(3)));
  assert.equal(res.status, 200);
  assert.equal((saved.at(-1) as { candidates: unknown[] }).candidates.length, 3);
});

test("a gzip bomb stops at the cap (413), nothing stored", async () => {
  const before = saved.length;
  // ~25 MB of one repeated byte gzips to a few kB.
  const bomb = gzipSync(Buffer.alloc(25_000_000, 0x20));
  assert.ok(bomb.byteLength < 100_000);
  const res = await route.PUT(put(bomb, { "content-encoding": "gzip" }));
  assert.equal(res.status, 413);
  assert.equal(saved.length, before);
});

test("a corrupt gzip body is a 400, an unknown encoding a 415", async () => {
  const corrupt = await route.PUT(put(new Uint8Array([1, 2, 3, 4]), { "content-encoding": "gzip" }));
  assert.equal(corrupt.status, 400);
  const brotli = await route.PUT(put(payload(1), { "content-encoding": "br" }));
  assert.equal(brotli.status, 415);
});

test("a save from another site is refused before inflating", async () => {
  const res = await route.PUT(put(gzipSync(payload(1)), { "content-encoding": "gzip", origin: "https://evil.example" }));
  assert.equal(res.status, 403);
});
