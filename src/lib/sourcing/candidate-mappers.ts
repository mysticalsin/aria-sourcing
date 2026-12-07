import { scoreCandidate } from "@/lib/scoring";
import type { GithubUser } from "@/lib/sourcing/github-identity";
import { skillsObservedIn } from "@/lib/sourcing/skill-evidence";
import { jobSeekingField } from "@/lib/sourcing/job-seeking";
import { linkedInLeadRelevance, roleHistory } from "@/lib/sourcing/lead-relevance";
import { experienceLine } from "@/lib/sourcing/experience-evidence";
import { geoTargetForJob, locationVerdict } from "@/lib/geo/target";
import { countryName } from "@/lib/geo/places";
import type { WebLead, WebSearchPlatform } from "@/lib/sourcing/web-leads";
import type { Campaign, Candidate, ScoringWeights } from "@/lib/types";
import { candidateProfileIdentity, dedupeCandidates, type CandidateDedupeIdentity } from "@/lib/rules";
import { roleToVerify } from "@/lib/sourcing/role-check";
import { genId, initialsFrom, wellFormedDeep } from "@/lib/utils";

export interface SourceResult {
  accepted: Candidate[];
  /** Known profiles of the campaign a run found again, with blanks filled. */
  updated?: Candidate[];
  /** `url`: the profile link of a person left out (shown on the latest run
   *  only, so a recruiter can spot a wrong exclusion). */
  skipped: { name: string; reason: string; url?: string }[];
}

export type CandidateMappingCampaign = Pick<
  Campaign,
  "id" | "jobAnalysis" | "scoringWeights"
> & {
  sourcingStrategy: Pick<Campaign["sourcingStrategy"], "excludedCompanies">;
};

/**
 * Profiles whose stated location (or LinkedIn country page) is outside the
 * campaign's search area are skipped with the reason; profiles that show no
 * location are kept (their location score stays neutral).
 */
export function keepInSearchArea<T>(
  items: T[],
  campaign: CandidateMappingCampaign,
  profile: (item: T) => { name: string; location?: string; countryHint?: string | null; url?: string },
): { kept: T[]; skipped: SourceResult["skipped"] } {
  const target = geoTargetForJob(campaign.jobAnalysis);
  if (!target) return { kept: items, skipped: [] };
  const kept: T[] = [];
  const skipped: SourceResult["skipped"] = [];
  for (const item of items) {
    const p = profile(item);
    const verdict = locationVerdict(p, target);
    if (verdict.status === "mismatch") skipped.push({ name: p.name, reason: verdict.reason, ...(p.url ? { url: p.url } : {}) });
    else kept.push(item);
  }
  return { kept, skipped };
}

export function mapGithubCandidates(
  users: GithubUser[],
  campaign: CandidateMappingCampaign,
  query: string,
  existing: CandidateDedupeIdentity[],
  weights: ScoringWeights = campaign.scoringWeights,
  /** False for a person the operator named (a specific profile added by hand):
   *  their location is scored, never a reason to refuse them. */
  options: { checkArea?: boolean } = {},
): SourceResult {
  const jd = campaign.jobAnalysis;
  const allSkills = [...jd.requiredSkills, ...jd.niceToHaveSkills];
  const area = options.checkArea === false
    ? { kept: users, skipped: [] }
    : keepInSearchArea(users, campaign, (u) => ({ name: (u.name && u.name.trim()) || u.login, location: u.location ?? "", url: u.htmlUrl }));
  const raw: Candidate[] = area.kept.map((user) => {
    const name = (user.name && user.name.trim()) || user.login;
    const bio = (user.bio ?? "").trim();
    const bioLower = bio.toLowerCase();
    const matched = allSkills.filter((skill) => bioLower.includes(skill.toLowerCase()));
    const techStack = Array.from(new Set([...(user.topLanguage ? [user.topLanguage] : []), ...matched]));
    return {
      id: genId("cand"),
      campaignId: campaign.id,
      name,
      email: user.email ?? "",
      avatarInitials: initialsFrom(name),
      currentTitle: "",
      currentCompany: (user.company ?? "").replace(/^@/, "").trim(),
      location: user.location ?? "",
      timezone: "",
      linkedinUrl: "",
      githubUrl: user.htmlUrl,
      sourcePlatform: "GitHub",
      sourceQuery: query,
      matchScore: 0,
      matchBreakdown: [],
      techStack,
      ...jobSeekingField(bio),
      yearsExperience: null,
      companyStageExperience: [],
      industryExperience: [],
      recentActivity: `${user.publicRepos} public repos, ${user.followers} followers`,
      stage: "Sourced",
      lastContactedAt: null,
      outreachHistory: [],
      replyHistory: [],
      booking: null,
      complianceFlags: {
        doNotContact: false,
        suppressed: false,
        unsubscribed: false,
        gdprExportRequested: false,
        anonymized: false,
        suppressedUntil: null,
      },
      createdAt: new Date().toISOString(),
      provenance: "live",
    };
  });

  const result = scoreAndDedupe(raw, campaign, existing, weights);
  return { accepted: result.accepted, skipped: [...area.skipped, ...result.skipped] };
}

/** The work history and years a LinkedIn result shows, as candidate fields:
 *  the jobs in the role first, then the others, newest first in each. */
function experienceFields(lead: WebLead, jd: Campaign["jobAnalysis"]): Pick<Candidate, "experience" | "experienceShown"> {
  if (!lead.experience?.length && !lead.yearsClaims?.length) return {};
  const history = roleHistory(lead, jd);
  const role = new Set(history.roleJobs);
  const jobs = [...history.roleJobs, ...(lead.experience ?? []).filter((job) => !role.has(job))];
  const lines = jobs.map(experienceLine);
  if (history.claim) lines.push(`In their words: "${history.claim}"`);
  return {
    ...(lines.length ? { experience: lines.slice(0, 8) } : {}),
    ...(history.total ? { experienceShown: { years: history.total, ...(history.inRole ? { inRole: history.inRole } : {}) } } : {}),
  };
}

export function mapWebSearchCandidates(
  leads: WebLead[],
  campaign: CandidateMappingCampaign,
  query: string,
  platform: WebSearchPlatform,
  existing: CandidateDedupeIdentity[],
  weights: ScoringWeights = campaign.scoringWeights,
): SourceResult {
  const jd = campaign.jobAnalysis;
  const allSkills = [...jd.requiredSkills, ...jd.niceToHaveSkills];
  // A LinkedIn result whose own text does not show the role (a recruiter, a
  // student, another job, a bare name) is not a candidate (lead-relevance.ts).
  const irrelevant: SourceResult["skipped"] = [];
  const unconfirmed = new Map<WebLead, string>();
  const relevant = platform !== "LinkedIn" ? leads : leads.filter((lead) => {
    const verdict = linkedInLeadRelevance(lead, jd);
    if (!verdict.ok) irrelevant.push({ name: lead.name, reason: verdict.reason, url: lead.url });
    else if (verdict.unconfirmed ?? verdict.pastRole) unconfirmed.set(lead, (verdict.unconfirmed ?? verdict.pastRole)!);
    return verdict.ok;
  });
  // Outside the search area (stated place or LinkedIn country page).
  const area = keepInSearchArea(relevant, campaign, (lead) => lead);
  irrelevant.push(...area.skipped);
  const raw: Candidate[] = area.kept.map((lead) => {
    // Only the brief's skills the public result text names (whole words).
    const techStack = skillsObservedIn(`${lead.title} ${lead.company} ${lead.snippet}`, allSkills);
    return {
      id: genId("cand"),
      campaignId: campaign.id,
      name: lead.name,
      email: "",
      avatarInitials: initialsFrom(lead.name),
      currentTitle: lead.title,
      currentCompany: lead.company,
      // A place the result text states, else the country of the LinkedIn
      // address, said as such; blank otherwise. Never guessed.
      location: lead.location ?? (lead.countryHint ? `${countryName(lead.countryHint)} (LinkedIn page)` : ""),
      timezone: "",
      linkedinUrl: platform === "LinkedIn" ? lead.url : "",
      githubUrl: "",
      sourceUrl: platform === "LinkedIn" ? undefined : lead.url,
      sourcePlatform: platform,
      sourceQuery: query,
      matchScore: 0,
      matchBreakdown: [],
      techStack,
      ...(lead.jobSeeking ? { jobSeeking: lead.jobSeeking } : {}),
      yearsExperience: null,
      ...(platform === "LinkedIn" ? experienceFields(lead, jd) : {}),
      companyStageExperience: [],
      industryExperience: [],
      recentActivity: [unconfirmed.get(lead), lead.snippet].filter(Boolean).join(" ") || `Found via ${platform} search.`,
      stage: "Sourced",
      lastContactedAt: null,
      outreachHistory: [],
      replyHistory: [],
      booking: null,
      complianceFlags: {
        doNotContact: false,
        suppressed: false,
        unsubscribed: false,
        gdprExportRequested: false,
        anonymized: false,
        suppressedUntil: null,
      },
      createdAt: new Date().toISOString(),
      provenance: "live",
    };
  });

  const result = scoreAndDedupe(raw, campaign, existing, weights);
  return { accepted: result.accepted, skipped: [...irrelevant, ...result.skipped] };
}

/**
 * A run that finds a known profile of this campaign again fills what its
 * record lacks (place, title, company, availability, work history), never
 * overwrites what it has. A profile whose role was to verify becomes
 * confirmed when the new result shows the role. Re-scored on the campaign's
 * brief.
 */
export function refreshKnownProfiles(
  existing: Candidate[],
  leads: WebLead[],
  campaign: CandidateMappingCampaign,
  weights: ScoringWeights = campaign.scoringWeights,
): Candidate[] {
  const jd = campaign.jobAnalysis;
  const allSkills = [...jd.requiredSkills, ...jd.niceToHaveSkills];
  const byIdentity = new Map(leads.map((lead) => [candidateProfileIdentity(lead.url), lead]));
  const updated: Candidate[] = [];
  for (const candidate of existing) {
    if (candidate.campaignId !== campaign.id || !candidate.linkedinUrl || candidate.complianceFlags.anonymized) continue;
    const lead = byIdentity.get(candidateProfileIdentity(candidate.linkedinUrl));
    if (!lead) continue;
    const patch: Partial<Candidate> = {};
    if (!candidate.location.trim() && (lead.location || lead.countryHint)) {
      patch.location = lead.location ?? `${countryName(lead.countryHint!)} (LinkedIn page)`;
    }
    if (!candidate.currentTitle.trim() && lead.title) patch.currentTitle = lead.title;
    if (!candidate.currentCompany.trim() && lead.company) patch.currentCompany = lead.company;
    if (!candidate.jobSeeking && lead.jobSeeking) patch.jobSeeking = lead.jobSeeking;
    const history = experienceFields(lead, jd);
    if (!candidate.experience?.length && history.experience) patch.experience = history.experience;
    if (history.experienceShown && (candidate.experienceShown?.years ?? 0) < history.experienceShown.years) patch.experienceShown = history.experienceShown;
    const verdict = linkedInLeadRelevance(lead, jd);
    if (roleToVerify(candidate) && verdict.ok && !verdict.unconfirmed) {
      const text = [verdict.pastRole, lead.snippet].filter(Boolean).join(" ");
      if (text) patch.recentActivity = text;
    }
    else if (/^Found via /.test(candidate.recentActivity) && lead.snippet) patch.recentActivity = lead.snippet;
    if (Object.keys(patch).length === 0) continue;
    const next: Candidate = { ...candidate, ...patch };
    next.techStack = [...new Set([...candidate.techStack, ...skillsObservedIn(`${next.currentTitle} ${next.currentCompany} ${lead.snippet}`, allSkills)])];
    const { score, breakdown } = scoreCandidate(next, jd, weights);
    updated.push(wellFormedDeep({ ...next, matchScore: score, matchBreakdown: breakdown }));
  }
  return updated;
}

function scoreAndDedupe(
  raw: Candidate[],
  campaign: CandidateMappingCampaign,
  existing: CandidateDedupeIdentity[],
  weights: ScoringWeights,
): SourceResult {
  const { accepted, skipped } = dedupeCandidates(raw, existing, {
    excludedCompanies: campaign.sourcingStrategy.excludedCompanies,
  });
  const scored = accepted.map((candidate) => {
    const { score, breakdown } = scoreCandidate(candidate, campaign.jobAnalysis, weights);
    // Any text from a provider is made well-formed before it is saved.
    return wellFormedDeep({ ...candidate, matchScore: score, matchBreakdown: breakdown });
  });
  return { accepted: scored, skipped };
}
