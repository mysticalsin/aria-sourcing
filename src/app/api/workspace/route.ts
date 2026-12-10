import type { NextRequest } from "next/server";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { readBoundedBody, readBoundedBytes } from "@/lib/api/validate";
import { json, refuseCrossSiteMutation, sessionClient } from "@/lib/supabase/session-route";
import { loadRemoteState, saveRemoteState } from "@/lib/supabase/workspace-data";
import type { WorkspaceState } from "@/lib/types";

/* The signed-in user's shared workspace: GET loads it (with the profile role),
 * PUT saves it under optimistic concurrency. Runs with the caller's session
 * (RLS); the browser never holds a Supabase token. */

export const dynamic = "force-dynamic";

/** The shared document holds every candidate (about 2.6 kB each): 24 MB is
 *  roughly 9,000 candidates. Browsers gzip big saves (src/lib/supabase/workspace.ts). */
const MAX_STATE_BYTES = 24_000_000;
/** A gzipped save on the wire; it inflates to at most MAX_STATE_BYTES. */
const MAX_GZIP_BYTES = 8_000_000;

const SaveSchema = z.object({
  workspaceId: z.string().uuid(),
  state: z.record(z.string(), z.unknown()),
  expectedUpdatedAt: z.string().min(1).max(64).nullable(),
});

class InvalidGzipError extends Error {}

/** Inflate a gzipped save, refusing past MAX_STATE_BYTES (a zip bomb stops
 *  at the cap instead of filling memory). */
function inflateBounded(bytes: Uint8Array): string {
  try {
    return gunzipSync(bytes, { maxOutputLength: MAX_STATE_BYTES }).toString("utf8");
  } catch (error) {
    if ((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" || error instanceof RangeError) throw error;
    throw new InvalidGzipError("invalid gzip body");
  }
}

export async function GET() {
  const client = await sessionClient();
  if (!client) return json({ status: "unavailable", dependency: "auth" });
  return json(await loadRemoteState(client));
}

export async function PUT(req: NextRequest) {
  const refused = refuseCrossSiteMutation(req);
  if (refused) return refused;
  const client = await sessionClient();
  if (!client) return json({ ok: false }, 503);
  const encoding = (req.headers.get("content-encoding") ?? "").trim().toLowerCase();
  if (encoding && encoding !== "gzip" && encoding !== "identity") {
    return json({ ok: false, error: "Unsupported content encoding." }, 415);
  }
  let raw: string;
  try {
    raw = encoding === "gzip"
      ? inflateBounded(await readBoundedBytes(req, MAX_GZIP_BYTES))
      : await readBoundedBody(req, MAX_STATE_BYTES);
  } catch (error) {
    if (error instanceof InvalidGzipError) return json({ ok: false, error: "Invalid workspace." }, 400);
    console.warn("workspace save refused: too large");
    return json({ ok: false, error: "The workspace is too large to save." }, 413);
  }
  let parsed: z.infer<typeof SaveSchema>;
  try {
    parsed = SaveSchema.parse(JSON.parse(raw));
  } catch {
    return json({ ok: false, error: "Invalid workspace." }, 400);
  }
  const result = await saveRemoteState(client, parsed.workspaceId, parsed.state as unknown as WorkspaceState, parsed.expectedUpdatedAt);
  return json(result);
}
