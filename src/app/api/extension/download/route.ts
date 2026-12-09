import { type NextRequest, NextResponse } from "next/server";
import { addressedOrigin } from "@/lib/api/same-origin-json";
import { EXTENSION_FOLDER, buildExtensionZip, extensionOrigin } from "@/lib/extension/package";
import { checkRateLimit, rateLimitKey } from "@/lib/rate-limit";
import { prodFailClosed, supabaseEnabled } from "@/lib/supabase/config";
import { getServerSupabase } from "@/lib/supabase/server";

/* The ARIA Chrome extension as a zip, already set to this ARIA's address
 * (src/lib/extension/package.ts). Signed-in users only. The address is the
 * one the browser used for this request; `?origin=` (the page's own
 * window.location.origin) may only change its scheme, never its host, so a
 * crafted link cannot hand out an extension that talks to another server. */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const json = (status: number, error: string) =>
  NextResponse.json({ ok: false, error }, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req: NextRequest) {
  const prodBlock = prodFailClosed();
  if (prodBlock) return prodBlock;
  let userId: string | null = null;
  if (supabaseEnabled) {
    const session = await getServerSupabase();
    const user = session ? (await session.auth.getUser()).data.user : null;
    if (!user) return json(401, "Sign in to ARIA to download the extension.");
    userId = user.id;
  }
  const rl = await checkRateLimit(rateLimitKey(req, "extension-download", userId), { windowMs: 60_000, max: 10 });
  if (!rl.ok) return json(429, "Too many downloads. Try again in a minute.");

  const addressed = addressedOrigin(req);
  if (!addressed) return json(400, "The address of this ARIA could not be read.");
  const asked = req.nextUrl.searchParams.get("origin");
  let origin = addressed;
  if (asked) {
    try {
      if (new URL(asked).host !== new URL(addressed).host) return json(400, "That address is not this ARIA.");
      origin = new URL(asked).origin;
    } catch {
      return json(400, "That ARIA address is not a URL.");
    }
  }
  const target = extensionOrigin(origin);
  if (!target.ok) return json(409, target.error);
  try {
    const built = buildExtensionZip(target.origin, target.https);
    return new Response(new Uint8Array(built.zip), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${EXTENSION_FOLDER}-${built.version}.zip"`,
        "Content-Length": String(built.zip.length),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    console.error(JSON.stringify({ event: "extension_package_failed", error: err instanceof Error ? err.message.slice(0, 160) : "unknown" }));
    return json(503, "The extension is not available on this server. Rebuild the app image (the extension folder must be in it).");
  }
}
