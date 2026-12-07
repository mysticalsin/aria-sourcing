// A LinkedIn profile read in the recruiter's own browser: "Add to ARIA" in
// the extension (issue 02, owner 2026-12-07). Signed in, the page shows what
// a search result rarely does: the headline and every job with its title,
// employer, dates and place. The extension sends the page's visible lines in
// order; this module reads them back and adds the person to a campaign, or
// completes them when they are already in it. Nothing is guessed: a field
// the lines do not hold stays blank.

import type { Candidate, CandidateLawfulBasis, WorkspaceState } from "@/lib/types";
import { isPlaceOnly } from "@/lib/geo/places";
import { candidatePhotoUrl } from "@/lib/candidate-photo";
import { candidateProfileIdentity, dedupeCandidates } from "@/lib/rules";
import { scoreCandidate } from "@/lib/scoring";
import { effectiveWeights } from "@/lib/skills";
import { makeActivity, recomputeMetrics, withActivity } from "@/lib/store/workspace-transitions";
import { clip, genId, initialsFrom, wellFormed, wellFormedDeep } from "@/lib/utils";
import { campaignAllowsManualCandidateIntake } from "./campaign-lifecycle";
import { experienceLine, isDegreeOrSchool, readDates, readYearsClaims, type ExperienceEntry, type YearsClaim } from "./experience-evidence";
import { roleHistory } from "./lead-relevance";
import { skillsObservedIn } from "./skill-evidence";
import { looksLikeJobTitle, looksLikeLocation } from "./web-leads";

export interface ProfilePage {
  /** https://www.linkedin.com/in/<id>, made canonical by the caller. */
  url: string;
  /** The page's main heading (the person's name). */
  name?: string;
  /** document.title: "Name | LinkedIn". */
  title?: string;
  /** The visible lines of the page, in order. */
  lines: string[];
  /** "experience": the "Show all experiences" page, only jobs on it. */
  section?: "experience";
  /** The profile photo (LinkedIn's image server only; anything else is dropped). */
  photo?: string;
}

export interface ReadProfile {
  name: string;
  headline: string;
  location: string;
  jobs: ExperienceEntry[];
  yearsClaims: YearsClaim[];
  /** About, experience and skills text, for the brief's skills. */
  text: string;
  /** "Show all 14 experiences": the page lists only part of the jobs. */
  moreJobs: number | null;
  /** Every job of the person is in `jobs` (the details page, or a profile
   *  page that lists them all). */
  complete: boolean;
  /** What was read, without the content: shown when a page reads badly. */
  read: { lines: number; sections: string[]; jobs: number; headline: boolean; place: boolean };
}

export const MAX_PAGE_LINES = 1500;

/** Buttons, counters and links that are not profile text. */
const NOISE = /^(?:show all\b.*|see all\b.*|afficher (?:tout|toutes|tous|les|plus)\b.*|voir (?:tout|toutes|tous|plus|les)\b.*|…?\s*(?:see more|voir plus|more|plus|show more|afficher plus)|message|follow|following|suivre|abonné|connect|se connecter|pending|en attente|contact info|coordonnées|open to|disponible pour|add profile section|ajouter une section.*|enhance profile|resources|ressources|save to pdf|enregistrer au format pdf|· ?\d+(?:st|nd|rd|th|er|e)\+?|\d+(?:st|nd|rd|th|er|e)\+? degree connection|relation de \d+e? niveau|he\/him|she\/her|they\/them|il\/lui|elle\/elle|iel\/iel|verified|vérifié|premium)$/i;

/** Visible lines made comparable: trimmed, well-formed, no button text, no
 *  line repeated right after itself (LinkedIn prints text twice for screen
 *  readers), at most MAX_PAGE_LINES. */
export function pageLines(lines: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const raw of lines) {
    if (typeof raw !== "string") continue;
    let line = clip(wellFormed(raw).replace(/\s+/g, " ").trim(), 600);
    // Drawn text can glue the visible copy to the screen-reader one:
    // "Ingénieur DevOpsIngénieur DevOps".
    const half = line.length / 2;
    if (line.length >= 4 && Number.isInteger(half) && line.slice(0, half) === line.slice(half)) line = line.slice(0, half).trim();
    if (!line || NOISE.test(line) || out[out.length - 1] === line) continue;
    out.push(line);
    if (out.length >= MAX_PAGE_LINES) break;
  }
  return out;
}

type Section = "top" | "about" | "activity" | "experience" | "education" | "skills" | "other";

const HEADERS: [RegExp, Section][] = [
  [/^(?:about|à propos|infos)$/i, "about"],
  [/^(?:activity|activité)$/i, "activity"],
  [/^(?:experience|expérience)$/i, "experience"],
  [/^(?:education|formation)$/i, "education"],
  [/^(?:skills|compétences)$/i, "skills"],
  [/^(?:licenses & certifications|licences et certifications|certifications|languages|langues|recommendations|recommandations|interests|centres d['’]intérêt|volunteering|volunteer experience|bénévolat|projects|projets|honors & awards|distinctions(?: et prix)?|courses|cours|publications|featured|sélection|services|people also viewed|autres profils consultés|people you may know|vous connaissez peut-être|more profiles for you|plus de profils pour vous|explore premium profiles|analytics|statistiques|causes|other section)$/i, "other"],
];

function sections(lines: string[]): Record<Section, string[]> {
  const out: Record<Section, string[]> = { top: [], about: [], activity: [], experience: [], education: [], skills: [], other: [] };
  let current: Section = "top";
  for (const line of lines) {
    const header = HEADERS.find(([pattern]) => pattern.test(line));
    if (header) {
      current = header[1];
      continue;
    }
    out[current].push(line);
  }
  return out;
}

/** "Full-time", "CDI", "Freelance": the kind of contract LinkedIn writes
 *  after the employer ("Mantu · Full-time"). */
const EMPLOYMENT = /(?:^|\s)(?:full-time|part-time|self-employed|freelance|contract|internship|apprenticeship|seasonal|temps plein|temps partiel|indépendant|cdi|cdd|stage|alternance|apprentissage|intérim|contrat\b.*|permanent)(?:$|\s)/i;
/** The length line of a group of jobs at one employer: "Full-time · 8 yrs
 *  3 mos", "8 ans 3 mois". */
const GROUP_LENGTH = /^(?:[\p{L} -]{2,30}\s·\s)?\d{1,2}\s*(?:yrs?|years?|ans?|mos?|months?|mois)(?:\s+\d{1,2}\s*(?:mos?|months?|mois))?$/iu;

const placeOf = (line: string | undefined): string => {
  const first = (line ?? "").split(" · ")[0]!.trim();
  return first && first.length <= 80 && (isPlaceOnly(first) || looksLikeLocation(first)) ? first : "";
};

/**
 * The jobs of a signed-in profile's experience section, one per dated line.
 * A job is printed as "Title / Employer · Full-time / Jan 2020 - Present ·
 * 4 yrs 11 mos / Lyon, ... · Hybrid"; several jobs at one employer share a
 * header "Employer / Full-time · 8 yrs 3 mos" and then print "Title /
 * dates / place" each.
 */
export function jobsFromLines(lines: string[], now: Date = new Date()): ExperienceEntry[] {
  const jobs: ExperienceEntry[] = [];
  let group: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const dates = readDates(line, now);
    if (!dates) {
      if (GROUP_LENGTH.test(line) && lines[i - 1] && !readDates(lines[i - 1]!)) group = lines[i - 1]!.split(" · ")[0]!.trim();
      continue;
    }
    const p1 = lines[i - 1] ?? "";
    const p2 = lines[i - 2] ?? "";
    const p1Parts = p1.split(" · ");
    let title = "";
    let company = "";
    if (p1Parts.length > 1 && EMPLOYMENT.test(p1Parts.slice(1).join(" "))) {
      // "Title / Employer · Full-time / dates"
      title = p2;
      company = p1Parts[0]!.trim();
      group = null;
    } else if (group && !(looksLikeJobTitle(p2) && !looksLikeJobTitle(p1))) {
      title = p1;
      company = group;
    } else if (looksLikeJobTitle(p1) || !p2 || readDates(p2)) {
      title = p1;
      group = null;
    } else {
      title = p2;
      company = p1Parts[0]!.trim();
      group = null;
    }
    // A job title is short: a sentence from a description is not one.
    if (!title || title.length > 100 || readDates(title) || GROUP_LENGTH.test(title)) continue;
    const place = placeOf(lines[i + 1]);
    jobs.push({
      title: clip(title, 120),
      ...(company ? { company: clip(company, 80) } : {}),
      ...dates,
      ...(place ? { place: clip(place, 80) } : {}),
    });
  }
  return jobs.slice(0, 30);
}

/** "Show all 14 experiences", "Afficher les 14 expériences". */
const MORE_JOBS = /^(?:show all|see all|afficher(?: les| tous les| toutes les)?|voir(?: les| toutes les)?)\s+(\d{1,3})\s+(?:experiences|expériences)\b/i;

/** "(3) Experience | Mika Fixture | LinkedIn" -> "Mika Fixture". */
function nameFromTitle(title: string): string {
  return title.replace(/^\(\d+\+?\)\s*/, "").split(" | ")
    .map((part) => part.trim())
    .filter((part) => part && !/^(?:linkedin|experience|expérience|education|formation|skills|compétences)$/i.test(part))[0]
    ?.split(" - ")[0]!.trim() ?? "";
}

/** Name, headline, place, jobs and own words of a profile page. */
export function readProfilePage(page: ProfilePage, now: Date = new Date()): ReadProfile {
  const moreLine = page.lines.find((line) => typeof line === "string" && MORE_JOBS.test(line.trim()));
  const moreJobs = moreLine ? Number(MORE_JOBS.exec(moreLine.trim())![1]) : null;
  const lines = pageLines(page.lines);
  const fromTitle = nameFromTitle(page.title ?? "");
  if (page.section === "experience") {
    // Only the jobs: the headings go, every other line is the list.
    const jobLines = lines.filter((line) => !HEADERS.some(([pattern]) => pattern.test(line)));
    const jobs = jobsFromLines(jobLines, now);
    const name = clip(wellFormed(page.name ?? "").replace(/\s+/g, " ").trim() || fromTitle, 160);
    return {
      name, headline: "", location: "", jobs, yearsClaims: [], text: jobLines.join(" · "), moreJobs: null,
      complete: jobs.length > 0,
      read: { lines: lines.length, sections: ["experience"], jobs: jobs.length, headline: false, place: false },
    };
  }
  const parts = sections(lines);
  const found = (Object.keys(parts) as Section[]).filter((key) => key !== "top" && parts[key].length > 0);
  const name = clip(wellFormed(page.name ?? "").replace(/\s+/g, " ").trim() || fromTitle || parts.top[0] || "", 160);
  const top = parts.top;
  const nameAt = top.findIndex((line) => line.toLowerCase() === name.toLowerCase());
  const afterName = nameAt >= 0 ? top.slice(nameAt + 1) : top;
  const location = afterName.map(placeOf).find(Boolean) ?? "";
  const headline = afterName.find((line) => !placeOf(line) && line.length <= 220 && !/^\d/.test(line) && line.toLowerCase() !== name.toLowerCase()) ?? "";
  // No section found at all (a page drawn without LinkedIn's usual
  // markup): the dated lines of the page, schools and degrees left out.
  // Sections found but no Experience: it was not drawn (a background tab):
  // no job here, the "Show all experiences" page gives them. Never the
  // About text: its dates are not jobs (live read, shift 477).
  const jobs = parts.experience.length
    ? jobsFromLines(parts.experience, now)
    : found.length === 0
      ? jobsFromLines(parts.top, now).filter((job) => !isDegreeOrSchool(job.title) && !isDegreeOrSchool(job.company ?? ""))
      : [];
  const own = [...parts.about, ...parts.activity].join(" · ");
  return {
    name,
    headline: clip(headline, 200),
    location: clip(location, 120),
    jobs,
    yearsClaims: readYearsClaims(own),
    text: [headline, ...parts.about, ...parts.experience, ...parts.skills].join(" · "),
    moreJobs,
    complete: jobs.length > 0 && (moreJobs === null || moreJobs <= jobs.length),
    read: { lines: lines.length, sections: found, jobs: jobs.length, headline: Boolean(headline), place: Boolean(location) },
  };
}

export type ClipOutcome =
  | { status: "added" | "updated"; candidateId: string; name: string; note?: string; read?: ReadProfile["read"] }
  | { status: "elsewhere"; candidateId: string; name: string; campaignTitle: string }
  | { status: "refused"; reason: string };

export interface ClipInput {
  campaignId: string;
  page: ProfilePage;
  lawfulBasis: CandidateLawfulBasis;
  now?: Date;
  /** A read queued by a scan: complete the candidate, never add one. */
  onlyKnown?: boolean;
  /** Who read the page: the recruiter clicking, or their extension after a scan. */
  via?: "click" | "scan";
}

/** The fields a page gives a candidate record. */
function pageFields(profile: ReadProfile, jd: Parameters<typeof roleHistory>[1], skills: string[], date: string) {
  const current = profile.jobs.find((job) => job.current);
  const history = roleHistory({ experience: profile.jobs, yearsClaims: profile.yearsClaims }, jd);
  const lines = profile.jobs.map(experienceLine);
  if (history.claim) lines.push(`In their words: "${history.claim}"`);
  return {
    // A headline that is not a job ("Passionate about cloud") or an employer
    // gives way to the current job's title.
    currentTitle: (looksLikeJobTitle(profile.headline) ? profile.headline : current?.title) ?? "",
    currentCompany: current?.company ?? "",
    location: profile.location,
    techStack: skillsObservedIn(profile.text, skills),
    ...(lines.length ? { experience: lines.slice(0, 24) } : {}),
    ...(history.total ? { experienceShown: { years: history.total, ...(history.inRole ? { inRole: history.inRole } : {}), ...(profile.complete ? { complete: true } : {}) } } : {}),
    recentActivity: `Profile read on LinkedIn in the recruiter's browser on ${date} (full page).`,
  };
}

const readBy = (via: ClipInput["via"], date: string) => via === "scan"
  ? `Profile read in full on LinkedIn on ${date}, after the scan (recruiter's extension).`
  : `Profile read on LinkedIn in the recruiter's browser on ${date} (full page).`;

/**
 * Adds the person a page shows to a campaign, or completes them when the
 * campaign already has them (the page is newer and complete: its headline,
 * employer, place and work history replace the search-result ones, and a
 * "Role to verify" profile becomes checked). Returns the new workspace, or
 * null when nothing changes, and what happened.
 */
export function clipProfileIntoState(state: WorkspaceState, input: ClipInput): { state: WorkspaceState | null; outcome: ClipOutcome } {
  const now = input.now ?? new Date();
  const campaign = state.campaigns.find((c) => c.id === input.campaignId);
  if (!campaign) return { state: null, outcome: { status: "refused", reason: "Campaign not found." } };
  if (!campaignAllowsManualCandidateIntake(campaign.status)) {
    return { state: null, outcome: { status: "refused", reason: `The campaign is ${campaign.status.toLowerCase()}: candidates cannot be added.` } };
  }
  const profile = readProfilePage(input.page, now);
  if (!profile.name) return { state: null, outcome: { status: "refused", reason: "No LinkedIn profile could be read on this page." } };
  const jd = campaign.jobAnalysis;
  const skills = [...jd.requiredSkills, ...jd.niceToHaveSkills];
  const weights = effectiveWeights(campaign.scoringWeights, state.skills);
  const date = now.toISOString().slice(0, 10);
  const fields = pageFields(profile, jd, skills, date);
  // The profile page lists the first jobs only: say how to read them all.
  const note = profile.moreJobs && profile.moreJobs > profile.jobs.length
    ? `This page shows ${profile.jobs.length} of ${profile.moreJobs} jobs: open "Show all experiences" on LinkedIn and add again to read them all.`
    : undefined;
  const identity = candidateProfileIdentity(input.page.url);
  const known = state.candidates.find((c) => !c.complianceFlags.anonymized && c.linkedinUrl && candidateProfileIdentity(c.linkedinUrl) === identity);

  if (!known && input.onlyKnown) {
    return { state: null, outcome: { status: "refused", reason: "This person is no longer in the campaign." } };
  }
  if (known && known.campaignId !== campaign.id) {
    const other = state.campaigns.find((c) => c.id === known.campaignId);
    return { state: null, outcome: { status: "elsewhere", candidateId: known.id, name: known.name, campaignTitle: other?.jobAnalysis.title ?? "another campaign" } };
  }
  if (known) {
    const details = input.page.section === "experience";
    // A page can show less than an earlier read (the "Show all experiences"
    // page has no about text): the person's own words and the larger years stay.
    const ownWords = (known.experience ?? []).filter((line) => line.startsWith("In their words:"));
    const experience = fields.experience ? [...new Set([...fields.experience, ...ownWords])] : known.experience;
    const shown = [known.experienceShown, fields.experienceShown].filter((x): x is NonNullable<typeof x> => Boolean(x));
    // The larger years stay; a complete history read once stays complete.
    const inRole = Math.max(0, ...shown.map((x) => x.inRole ?? 0));
    const experienceShown = shown.length
      ? { years: Math.max(...shown.map((x) => x.years)), ...(inRole ? { inRole } : {}), ...(shown.some((x) => x.complete) ? { complete: true } : {}) }
      : undefined;
    const next: Candidate = {
      ...known,
      // The profile page's headline, employer and place are newer than a
      // search result's; the "Show all experiences" page has none of its own.
      currentTitle: details ? known.currentTitle || fields.currentTitle : fields.currentTitle || known.currentTitle,
      currentCompany: details ? known.currentCompany || fields.currentCompany : fields.currentCompany || known.currentCompany,
      location: details ? known.location || fields.location : fields.location || known.location,
      techStack: [...new Set([...known.techStack, ...fields.techStack])],
      ...(experience ? { experience } : {}),
      ...(experienceShown ? { experienceShown } : {}),
      ...(candidatePhotoUrl(input.page.photo) ? { avatarUrl: candidatePhotoUrl(input.page.photo) } : {}),
      recentActivity: readBy(input.via, date),
    };
    const { score, breakdown } = scoreCandidate(next, jd, weights);
    const updated = wellFormedDeep({ ...next, matchScore: score, matchBreakdown: breakdown });
    let after: WorkspaceState = { ...state, candidates: state.candidates.map((c) => (c.id === known.id ? updated : c)) };
    after = recomputeMetrics(after, campaign.id);
    after = withActivity(after, makeActivity({
      type: "sourcing", title: `Updated ${known.name} from LinkedIn`, notes: "Read from the LinkedIn page the recruiter had open (browser extension).",
      outcome: "1 updated", campaignId: campaign.id, linkedEntityType: "candidate", linkedEntityId: known.id,
    }), campaign.id);
    return { state: after, outcome: { status: "updated", candidateId: known.id, name: known.name, ...(note ? { note } : {}), read: profile.read } };
  }

  const at = now.toISOString();
  const photo = candidatePhotoUrl(input.page.photo);
  const raw: Candidate = {
    id: genId("cand"),
    campaignId: campaign.id,
    name: profile.name,
    email: "",
    avatarInitials: initialsFrom(profile.name),
    ...(photo ? { avatarUrl: photo } : {}),
    currentTitle: fields.currentTitle,
    currentCompany: fields.currentCompany,
    location: fields.location,
    timezone: "",
    linkedinUrl: input.page.url,
    githubUrl: "",
    sourcePlatform: "LinkedIn",
    sourceQuery: "Added from the LinkedIn page (browser extension)",
    matchScore: 0,
    matchBreakdown: [],
    techStack: fields.techStack,
    yearsExperience: null,
    ...(fields.experience ? { experience: fields.experience } : {}),
    ...(fields.experienceShown ? { experienceShown: fields.experienceShown } : {}),
    companyStageExperience: [],
    industryExperience: [],
    recentActivity: fields.recentActivity,
    stage: "Sourced",
    lastContactedAt: null,
    outreachHistory: [],
    replyHistory: [],
    booking: null,
    complianceFlags: { doNotContact: false, suppressed: false, unsubscribed: false, gdprExportRequested: false, anonymized: false, suppressedUntil: null },
    createdAt: at,
    provenance: "manual",
    leadSource: "Outbound",
    lawfulBasis: input.lawfulBasis,
    lawfulBasisRecordedAt: at,
    lawfulBasisSource: "operator_selection",
  };
  const { accepted, skipped } = dedupeCandidates([raw], state.candidates, { excludedCompanies: campaign.sourcingStrategy.excludedCompanies });
  if (!accepted.length) return { state: null, outcome: { status: "refused", reason: skipped[0]?.reason ?? "Not added." } };
  const { score, breakdown } = scoreCandidate(accepted[0]!, jd, weights);
  const candidate = wellFormedDeep({ ...accepted[0]!, matchScore: score, matchBreakdown: breakdown });
  let after: WorkspaceState = { ...state, candidates: [candidate, ...state.candidates] };
  after = recomputeMetrics(after, campaign.id);
  after = withActivity(after, makeActivity({
    type: "sourcing", title: `Added ${candidate.name} from LinkedIn`, notes: "Read from the LinkedIn page the recruiter had open (browser extension).",
    outcome: "1 accepted", campaignId: campaign.id, linkedEntityType: "candidate", linkedEntityId: candidate.id,
  }), campaign.id);
  return { state: after, outcome: { status: "added", candidateId: candidate.id, name: candidate.name, ...(note ? { note } : {}), read: profile.read } };
}
