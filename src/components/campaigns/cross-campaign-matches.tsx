"use client";

import * as React from "react";
import { Card, CardBody, CardHeader, CardTitle, Eyebrow } from "@/components/ui";
import { CandidateTable } from "@/components/candidates/candidate-table";
import { useCandidates, useSkills } from "@/lib/store";
import { scoreCandidate } from "@/lib/scoring";
import { effectiveWeights } from "@/lib/skills";
import { geoTargetForJob, locationVerdict } from "@/lib/geo/target";
import { isCandidateErasureTombstone } from "@/lib/candidate-privacy";
import type { Campaign, Candidate } from "@/lib/types";

const MIN_SCORE = 70;
const CLOSED_STAGES = new Set(["Hired", "Rejected", "Not Interested", "Suppressed"]);

/** People already in the workspace, sourced for another campaign, who fit
 *  this brief: scored on this campaign's brief, outside the search area and
 *  do-not-contact people left out. Free, and they are known profiles. */
export function useCrossCampaignMatches(campaign: Campaign): Candidate[] {
  const candidates = useCandidates();
  const skills = useSkills();
  return React.useMemo(() => {
    const weights = effectiveWeights(campaign.scoringWeights, skills);
    const target = geoTargetForJob(campaign.jobAnalysis);
    return candidates
      .filter((c) => c.campaignId !== campaign.id && !CLOSED_STAGES.has(c.stage) && !isCandidateErasureTombstone(c))
      .filter((c) => !c.complianceFlags.doNotContact && !c.complianceFlags.suppressed && !c.complianceFlags.unsubscribed && !c.complianceFlags.anonymized)
      .filter((c) => !target || locationVerdict({ location: c.location }, target).status !== "mismatch")
      .map((c) => ({ ...c, matchScore: scoreCandidate(c, campaign.jobAnalysis, weights).score }))
      .filter((c) => c.matchScore >= MIN_SCORE)
      .sort((a, b) => b.matchScore - a.matchScore)
      .slice(0, 10);
  }, [candidates, skills, campaign]);
}

export function CrossCampaignMatches({ campaign, onSelect }: { campaign: Campaign; onSelect: (c: Candidate) => void }) {
  const matches = useCrossCampaignMatches(campaign);
  if (matches.length === 0) return null;
  return (
    <Card data-cross-campaign-matches>
      <CardHeader>
        <Eyebrow>Already in ARIA</Eyebrow>
        <CardTitle className="mt-1">
          {matches.length === 1 ? "1 person" : `${matches.length} people`} from your other campaigns fit this brief
        </CardTitle>
        <p className="mt-1 text-sm text-muted">
          Scored on this campaign&apos;s brief (at least {MIN_SCORE}/100), in its search area, not marked do-not-contact. They stay in their own campaign; open a profile to decide.
        </p>
      </CardHeader>
      <CardBody className="pt-0">
        <CandidateTable candidates={matches} onSelect={onSelect} showCampaign />
      </CardBody>
    </Card>
  );
}
