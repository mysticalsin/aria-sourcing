import { type NextRequest, NextResponse } from "next/server";
import { PHOTO_MAX_BYTES } from "@/lib/account/model";
import { AccountError, removePhoto, requireAccount, setPhoto } from "@/lib/account/server";
import { readBoundedBytes } from "@/lib/api/validate";

/* My profile photo: PUT the image bytes (the page has already cropped and
 * resized it to a 256 px square), DELETE to remove it. The type is read from
 * the bytes, never from the request's Content-Type. Owner 2026-12-08. */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const json = (body: Record<string, unknown>, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

function failure(err: unknown) {
  if (err instanceof AccountError) return json({ ok: false, error: err.message }, err.status);
  console.error(JSON.stringify({ event: "account_photo_failed", error: err instanceof Error ? err.name : "unknown" }));
  return json({ ok: false, error: "The photo is unavailable right now." }, 503);
}

export async function PUT(req: NextRequest) {
  const auth = await requireAccount(req, { mutation: true, scope: "account-photo", perMinute: 20 });
  if (!auth.ok) return auth.response;
  // Streamed and cut off at the cap, so a chunked upload without a
  // Content-Length cannot make the server buffer an unbounded body.
  let bytes: Uint8Array;
  try {
    bytes = await readBoundedBytes(req, PHOTO_MAX_BYTES);
  } catch {
    return json({ ok: false, error: "The photo is too large." }, 413);
  }
  try {
    const version = await setPhoto(auth.ctx, bytes);
    return json({ ok: true, photoVersion: version });
  } catch (err) {
    return failure(err);
  }
}

export async function DELETE(req: NextRequest) {
  const auth = await requireAccount(req, { mutation: true, scope: "account-photo", perMinute: 20 });
  if (!auth.ok) return auth.response;
  try {
    await removePhoto(auth.ctx);
    return json({ ok: true, photoVersion: null });
  } catch (err) {
    return failure(err);
  }
}
