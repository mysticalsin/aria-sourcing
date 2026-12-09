import type { NextRequest } from "next/server";
import { json, sessionClient } from "@/lib/supabase/session-route";
import { loadRemoteVersion } from "@/lib/supabase/workspace-data";

/* The workspace's version (updated_at) only: the background refresh's cheap probe. */

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const workspaceId = req.nextUrl.searchParams.get("workspaceId") ?? "";
  const client = await sessionClient();
  if (!client || !/^[0-9a-f-]{36}$/i.test(workspaceId)) return json({ ok: false }, 400);
  const version = await loadRemoteVersion(client, workspaceId);
  return version === undefined ? json({ ok: false }, 503) : json({ ok: true, updatedAt: version });
}
