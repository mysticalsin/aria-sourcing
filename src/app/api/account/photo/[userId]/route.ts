import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AccountError, readPhoto, requireAccount } from "@/lib/account/server";

/* A teammate's profile photo (same workspace only; anyone else gets 404).
 * The URL carries the photo's version (?v=), so the browser may keep it
 * privately until it changes. Owner 2026-12-08. */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const UserId = z.string().uuid();

export async function GET(req: NextRequest, { params }: { params: Promise<{ userId: string }> }) {
  const auth = await requireAccount(req, { scope: "account-photo-read", perMinute: 600 });
  if (!auth.ok) return auth.response;
  const userId = UserId.safeParse((await params).userId);
  if (!userId.success) return new NextResponse(null, { status: 404 });
  try {
    const photo = await readPhoto(auth.ctx, userId.data);
    if (!photo) return new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store" } });
    // The same instant may come back as "...Z" (upload answer) or "...+00:00" (database): compare the time.
    const asked = Date.parse(req.nextUrl.searchParams.get("v") ?? "");
    const versioned = Number.isFinite(asked) && asked === Date.parse(photo.version);
    return new Response(new Uint8Array(photo.bytes), {
      headers: {
        "Content-Type": photo.type,
        "Content-Length": String(photo.bytes.length),
        "Cache-Control": versioned ? "private, max-age=31536000, immutable" : "private, no-cache",
        ETag: `"${photo.version}"`,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (err) {
    if (err instanceof AccountError) return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    return new NextResponse(null, { status: 503 });
  }
}
