// "Add to ARIA" from the extension (issue 02, owner 2026-12-07): the
// recruiter is on a LinkedIn profile in their own browser and adds that
// person to a campaign in one click. The extension sends the page's visible
// lines (no extra LinkedIn request); ARIA reads them (profile-page.ts).
// Authenticated by the pairing token, like the rest of the bridge.
//   POST { action: "campaigns" }   campaigns a person can be added to
//   POST { action: "add", campaignId, lawfulBasis, page: { url, name?, title?, lines } }

import type { NextRequest } from "next/server";
import { z } from "zod";
import { validateBody } from "@/lib/api/validate";
import { isErasureRefusal, mutateWorkspace, readWorkspace } from "@/lib/agents/server/workspace";
import { okJson, requireBridgeExtension, serverError } from "@/lib/linkedin-bridge/server";
import { canonicalLinkedInProfileUrl } from "@/lib/sourcing/claude-web-search";
import { campaignAllowsManualCandidateIntake } from "@/lib/sourcing/campaign-lifecycle";
import { MAX_PAGE_LINES, clipProfileIntoState, type ClipOutcome } from "@/lib/sourcing/profile-page";
import { CANDIDATE_LAWFUL_BASES } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ClipSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("campaigns") }),
  z.object({
    action: z.literal("add"),
    campaignId: z.string().min(1).max(120),
    lawfulBasis: z.enum(CANDIDATE_LAWFUL_BASES),
    page: z.object({
      url: z.string().max(400),
      /** The "Show all experiences" page (/in/<id>/details/experience/). */
      section: z.literal("experience").optional(),
      name: z.string().max(200).optional(),
      title: z.string().max(400).optional(),
      /** The top card's photo (media.licdn.com only: candidatePhotoUrl). */
      photo: z.string().max(2000).optional(),
      lines: z.array(z.string().max(2000)).max(MAX_PAGE_LINES),
    }),
  }),
]);

export async function POST(req: NextRequest) {
  const auth = await requireBridgeExtension(req, "clip", 20);
  if (!auth.ok) return auth.response;
  const { svc, account } = auth;
  const validated = await validateBody(req, ClipSchema, { maxBytes: 400_000 });
  if (!validated.ok) return validated.response;
  const body = validated.data;

  if (body.action === "campaigns") {
    try {
      const { state } = await readWorkspace(svc, account.workspace_id);
      const campaigns = state.campaigns
        .filter((c) => campaignAllowsManualCandidateIntake(c.status))
        .map((c) => ({ id: c.id, title: c.jobAnalysis.title, status: c.status }));
      return okJson({ campaigns, activeCampaignId: state.activeCampaignId ?? null });
    } catch {
      return serverError("The workspace could not be read.");
    }
  }

  const url = canonicalLinkedInProfileUrl(body.page.url);
  if (!url) return okJson({ outcome: { status: "refused", reason: "This page is not a LinkedIn profile." } satisfies ClipOutcome });

  let outcome: ClipOutcome = { status: "refused", reason: "Not added." };
  try {
    await mutateWorkspace(svc, account.workspace_id, (state) => {
      const result = clipProfileIntoState(state, { campaignId: body.campaignId, lawfulBasis: body.lawfulBasis, page: { ...body.page, url } });
      outcome = result.outcome;
      return result.state;
    });
  } catch (error) {
    // A person who asked for their data to be erased is never added again:
    // the database refuses the save (workspace_state trigger), the final
    // guard. (Its lookup function is not callable by the service role, so it
    // is not asked first: shift 477, "The erasure register could not be
    // checked".)
    if (isErasureRefusal(error)) {
      return okJson({ outcome: { status: "refused", reason: "This person asked for their data to be erased: ARIA does not add them again." } satisfies ClipOutcome });
    }
    return serverError("The candidate could not be saved. Try again.");
  }
  return okJson({ outcome });
}
