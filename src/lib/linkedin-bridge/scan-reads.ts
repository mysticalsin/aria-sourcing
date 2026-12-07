// The one way sourcing reaches the bridge (owner 2026-12-07): once a scan's
// LinkedIn step is done, its profiles are queued for the scanning user's
// own extension (profile-reads.ts), as part of the scan ("transparent,
// during the sourcing"): no option to tick, only a user without a paired
// extension gets none. Idempotent: a profile is queued once.

import "server-only";
import type { CampaignSourcingJob } from "@/lib/sourcing/unified-contract";
import type { WorkspaceState } from "@/lib/types";
import { getServiceSupabase } from "@/lib/supabase/server";
import { linkedInBridgeEnabled } from "./policy";
import { queueProfileReads, readsForScan } from "./profile-reads";

export async function queueScanReads(job: CampaignSourcingJob): Promise<void> {
  const steps = job.steps.filter((s) => s.source === "WebSearch" && s.status === "completed" && s.readFullProfiles !== false && s.providerRunId);
  const svc = getServiceSupabase();
  if (!steps.length || !svc || !linkedInBridgeEnabled()) return;
  const { data, error } = await svc.from("workspace_state").select("state").eq("workspace_id", job.workspace_id).single();
  if (error || !data?.state) throw new Error("Workspace unavailable.");
  const state = data.state as WorkspaceState;
  for (const step of steps) {
    await queueProfileReads(svc, {
      workspaceId: job.workspace_id, userId: job.actor_id, campaignId: job.campaign_id,
      reads: readsForScan(state.candidates ?? [], job.campaign_id, [job.id, step.providerRunId!]),
    });
  }
}
