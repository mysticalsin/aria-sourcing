import type { NextRequest } from "next/server";
import { z } from "zod";
import { readBoundedBody } from "@/lib/api/validate";
import { json, refuseCrossSiteMutation, sessionClient } from "@/lib/supabase/session-route";
import { loadRemoteState, saveRemoteState } from "@/lib/supabase/workspace-data";
import type { WorkspaceState } from "@/lib/types";

/* The signed-in user's shared workspace: GET loads it (with the profile role),
 * PUT saves it under optimistic concurrency. Runs with the caller's session
 * (RLS); the browser never holds a Supabase token. */

export const dynamic = "force-dynamic";

const MAX_STATE_BYTES = 8_000_000;

const SaveSchema = z.object({
  workspaceId: z.string().uuid(),
  state: z.record(z.string(), z.unknown()),
  expectedUpdatedAt: z.string().min(1).max(64).nullable(),
});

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
  let raw: string;
  try {
    raw = await readBoundedBody(req, MAX_STATE_BYTES);
  } catch {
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
