import { NextResponse, type NextRequest } from "next/server";
import { classifySameOriginJsonRequest } from "@/lib/api/same-origin-json";
import { getServerSupabase } from "@/lib/supabase/server";
import type { WorkspaceClient } from "@/lib/supabase/workspace-data";

/* Shared plumbing for the routes the browser uses in place of a Supabase
 * client of its own: the caller's session comes from the httpOnly cookies,
 * answers are never cached, mutations must come from this origin as JSON. */

export const NO_STORE = { "Cache-Control": "no-store" } as const;

export function json(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/** The caller's user-scoped client, or null when Supabase is not configured. */
export async function sessionClient(): Promise<WorkspaceClient | null> {
  return (await getServerSupabase()) as WorkspaceClient | null;
}

/** A refusal for a mutation another site could have started, or null. */
export function refuseCrossSiteMutation(req: NextRequest): NextResponse | null {
  const verdict = classifySameOriginJsonRequest(req);
  if (verdict === "ok") return null;
  return verdict === "unsupported_media_type"
    ? json({ ok: false, error: "Send JSON." }, 415)
    : json({ ok: false, error: "Cross-origin request refused." }, 403);
}
