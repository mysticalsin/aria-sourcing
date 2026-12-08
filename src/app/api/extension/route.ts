import { NextResponse } from "next/server";
import { extensionVersion } from "@/lib/extension/package";

/* The version of the ARIA Chrome extension this server hands out, so the
 * app can tell a user that the copy in their browser is out of date. Not
 * secret (the manifest version only). */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const version = extensionVersion();
  return NextResponse.json({ ok: true, available: version !== null, version }, { headers: { "Cache-Control": "no-store" } });
}
