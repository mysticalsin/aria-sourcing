// A full profile read after a scan (owner 2026-12-07): the extension posts
// the page it read in a background tab (profile-reads.ts queued it). ARIA
// completes the candidate from it, exactly like "Add to ARIA" on a known
// profile, and queues the "Show all experiences" page when the profile
// page lists part of the jobs. Authenticated by the pairing token.
//   POST { readId, page: { url, section?, name?, title?, lines } } | { readId, error }

import type { NextRequest } from "next/server";
import { z } from "zod";
import { validateBody } from "@/lib/api/validate";
import { isErasureRefusal, mutateWorkspace } from "@/lib/agents/server/workspace";
import { okJson, requireBridgeExtension, serverError } from "@/lib/linkedin-bridge/server";
import { PROFILE_READ_COLUMNS, READ_MAX_ATTEMPTS, urlPublicId, type ProfileReadRow } from "@/lib/linkedin-bridge/profile-reads";
import { canonicalLinkedInProfileUrl } from "@/lib/sourcing/claude-web-search";
import { MAX_PAGE_LINES, clipProfileIntoState, type ClipOutcome } from "@/lib/sourcing/profile-page";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ReadSchema = z.object({
  readId: z.string().uuid(),
  page: z.object({
    url: z.string().max(400),
    section: z.literal("experience").optional(),
    name: z.string().max(200).optional(),
    title: z.string().max(400).optional(),
    /** The top card's photo (media.licdn.com only: candidatePhotoUrl). */
    photo: z.string().max(2000).optional(),
    lines: z.array(z.string().max(2000)).max(MAX_PAGE_LINES),
  }).optional(),
  error: z.string().max(300).optional(),
});

const sameId = (a: string, b: string) => {
  try {
    return decodeURIComponent(a).toLowerCase() === decodeURIComponent(b).toLowerCase();
  } catch {
    return a.toLowerCase() === b.toLowerCase();
  }
};

export async function POST(req: NextRequest) {
  const auth = await requireBridgeExtension(req, "profile-read", 30);
  if (!auth.ok) return auth.response;
  const { svc, account } = auth;
  const validated = await validateBody(req, ReadSchema, { maxBytes: 400_000 });
  if (!validated.ok) return validated.response;
  const body = validated.data;
  const nowIso = new Date().toISOString();

  const { data, error } = await svc.from("linkedin_bridge_profile_reads").select(PROFILE_READ_COLUMNS)
    .eq("id", body.readId).eq("account_id", account.id).maybeSingle();
  if (error) return serverError("The read could not be found.");
  const row = data as ProfileReadRow | null;
  if (!row || row.status !== "reading") return okJson({ ignored: true });
  const finish = (patch: Record<string, unknown>) => svc.from("linkedin_bridge_profile_reads")
    .update({ claim_until: null, updated_at: nowIso, ...patch }).eq("id", row.id).eq("status", "reading");

  // The page could not be read, or is not the profile asked for (a sign-in
  // wall, a redirect): tried again, then given up.
  const url = body.page ? canonicalLinkedInProfileUrl(body.page.url) : null;
  // The id as the URL writes it: an accent or a symbol stays comparable.
  const pageId = url ? urlPublicId(url) : null;
  if (!body.page || !url || !pageId || !sameId(pageId, row.public_id)) {
    const reason = (body.error || (body.page ? "LinkedIn showed another page (signed out?)." : "The page could not be read.")).slice(0, 300);
    await finish(row.attempts >= READ_MAX_ATTEMPTS ? { status: "failed", error: reason } : { status: "queued", error: reason });
    return okJson({ status: "retry" });
  }

  let outcome: ClipOutcome = { status: "refused", reason: "Not read." };
  try {
    await mutateWorkspace(svc, account.workspace_id, (state) => {
      const result = clipProfileIntoState(state, {
        campaignId: row.campaign_id, lawfulBasis: "legitimate_interest", onlyKnown: true, via: "scan",
        page: { ...body.page!, url },
      });
      outcome = result.outcome;
      return result.state;
    });
  } catch (err) {
    if (isErasureRefusal(err)) {
      await finish({ status: "skipped", error: "The person's data was erased." });
      return okJson({ status: "skipped" });
    }
    return serverError("The candidate could not be saved.");
  }
  const result = outcome as ClipOutcome;
  if (result.status !== "updated" && result.status !== "added") {
    await finish({ status: "skipped", error: (result.status === "refused" ? result.reason : "Not in this campaign.").slice(0, 300) });
    return okJson({ status: "skipped" });
  }
  const jobs = result.read?.jobs ?? 0;
  await finish({ status: "done", read_at: nowIso, jobs: Math.min(100, jobs), error: jobs ? null : "No job with dates on the page." });
  // Every job is on the "Show all experiences" page, read next: when the
  // profile page lists the first jobs only, and when it showed none (in a
  // background tab LinkedIn does not draw the lazy Experience card; the
  // details page loads its list at once: first live reads, shift 477).
  if (row.page === "profile" && (result.note || jobs === 0)) {
    await svc.from("linkedin_bridge_profile_reads").upsert({
      account_id: row.account_id, workspace_id: row.workspace_id, campaign_id: row.campaign_id,
      candidate_id: row.candidate_id, public_id: row.public_id, page: "experience",
    }, { onConflict: "account_id,candidate_id,page", ignoreDuplicates: true });
  }
  return okJson({ status: "done", jobs });
}
