// Full profile reads after a scan (owner 2026-12-07), seen from the app:
//   GET ?campaignId=  whether the signed-in user's extension is paired, and
//                     how far the reads of this campaign are.
// Reads happen in the user's own LinkedIn session; another user's reads are
// never shown.

import type { NextRequest } from "next/server";
import { readBridgePolicy } from "@/lib/linkedin-bridge/policy";
import { readCounts } from "@/lib/linkedin-bridge/profile-reads";
import { accountForUser, badRequest, okJson, requireBridgeUser, serverError } from "@/lib/linkedin-bridge/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The extension polls every minute; three missed polls means it is offline. */
const ONLINE_WINDOW_MS = 3 * 60 * 1000;

export async function GET(req: NextRequest) {
  const auth = await requireBridgeUser(req);
  if (!auth.ok) return auth.response;
  const campaignId = req.nextUrl.searchParams.get("campaignId") ?? "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(campaignId)) return badRequest("campaignId is required.");
  try {
    const account = await accountForUser(auth.ctx);
    if (!account) return okJson({ paired: false });
    const { counts, readingCandidateId } = await readCounts(auth.ctx.svc, account.id, campaignId);
    const online = account.last_seen_at !== null && Date.now() - Date.parse(account.last_seen_at) < ONLINE_WINDOW_MS;
    return okJson({ paired: true, online, sessionPresent: account.session_present, dailyCap: readBridgePolicy().dailyLookupCap, counts, readingCandidateId });
  } catch {
    return serverError("The profile reads could not be read.");
  }
}

