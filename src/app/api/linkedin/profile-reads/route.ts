// Full profile reads after a scan (owner 2026-12-07), seen from the app:
//   GET ?campaignId=  whether the signed-in user's extension is paired, and
//                     how far the reads of this campaign are.
//   POST { campaignId } "Read this campaign's profiles in full": the user's
//                     click queues every LinkedIn profile of the campaign not
//                     read yet (failed ones again) for their own extension.
// Reads happen in the user's own LinkedIn session; another user's reads are
// never shown.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { validateBody } from "@/lib/api/validate";
import { readBridgePolicy } from "@/lib/linkedin-bridge/policy";
import { queueProfileReads, readCounts, readsForCampaign } from "@/lib/linkedin-bridge/profile-reads";
import type { WorkspaceState } from "@/lib/types";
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
    const counts = await readCounts(auth.ctx.svc, account.id, campaignId);
    const online = account.last_seen_at !== null && Date.now() - Date.parse(account.last_seen_at) < ONLINE_WINDOW_MS;
    return okJson({ paired: true, online, sessionPresent: account.session_present, dailyCap: readBridgePolicy().dailyLookupCap, counts });
  } catch {
    return serverError("The profile reads could not be read.");
  }
}

const QueueSchema = z.object({ campaignId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/) }).strict();

export async function POST(req: NextRequest) {
  const auth = await requireBridgeUser(req, { mutation: true });
  if (!auth.ok) return auth.response;
  const validated = await validateBody(req, QueueSchema, { maxBytes: 1_000 });
  if (!validated.ok) return validated.response;
  const { campaignId } = validated.data;
  const { svc, workspaceId, userId } = auth.ctx;
  try {
    const account = await accountForUser(auth.ctx);
    if (!account) return badRequest("Pair the LinkedIn extension first (Settings › LinkedIn).");
    const { data, error } = await svc.from("workspace_state").select("state").eq("workspace_id", workspaceId).single();
    if (error || !data?.state) return serverError("The workspace could not be read.");
    const state = data.state as WorkspaceState;
    if (!state.campaigns.some((c) => c.id === campaignId)) return badRequest("Campaign not found.");
    // Read again what failed; leave what is read or waiting.
    await svc.from("linkedin_bridge_profile_reads").update({ status: "queued", attempts: 0, error: null, claim_until: null, updated_at: new Date().toISOString() })
      .eq("account_id", account.id).eq("campaign_id", campaignId).eq("status", "failed");
    const { data: rows, error: readError } = await svc.from("linkedin_bridge_profile_reads").select("candidate_id")
      .eq("account_id", account.id).eq("campaign_id", campaignId).eq("page", "profile");
    if (readError) return serverError("The profile reads could not be read.");
    const known = new Set(((rows as { candidate_id: string }[] | null) ?? []).map((r) => r.candidate_id));
    const queued = await queueProfileReads(svc, { workspaceId, userId, campaignId, reads: readsForCampaign(state.candidates ?? [], campaignId, known) });
    return okJson({ queued: queued ?? 0 });
  } catch {
    return serverError("The profile reads could not be queued.");
  }
}
