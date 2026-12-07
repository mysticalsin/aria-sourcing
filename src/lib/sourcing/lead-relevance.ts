// Does a LinkedIn search result look like a candidate for this role?
//
// A web search for "Data Engineer Paris" returns data engineers, but also
// recruiters hiring data engineers, students, data analysts and people whose
// page only shows a name and an employer. Those results used to become
// candidates and fill the list with poor matches. A result is kept when its
// own text (headline, company, the text Claude cited) shows the role:
// - the job title's words (French and English forms count as the same word,
//   "Développeur" = "Developer", "Ingénieur" = "Engineer"), in the headline,
//   in a job of the experience list (current or past) or in the person's own
//   words ("10 ans en tant qu'ingénieur DevOps"), or
// - at least two of the brief's required skills (one when it lists one).
// Recruiters and students are left out unless the role itself is one.
// Only text the result contains is used; nothing is inferred.

import type { JobAnalysis } from "@/lib/types";
import { skillsObservedIn } from "./skill-evidence";
import { experienceLine, monthsCovered, type ExperienceEntry } from "./experience-evidence";
import type { WebLead } from "./web-leads";

/** `unconfirmed`: kept although the result text does not show the role
 *  (see the role-search rule below); the reason is shown on the profile.
 *  `pastRole`: the role is only in a past job, said as such. */
export type LeadVerdict = { ok: true; unconfirmed?: string; pastRole?: string } | { ok: false; reason: string };

const TITLE_STOPWORDS = new Set([
  "a", "an", "and", "of", "the", "for", "in", "with", "at", "to", "on", "or",
  "de", "du", "des", "la", "le", "les", "en", "et", "au", "aux", "pour", "d", "l", "un", "une", "ou",
  "h", "f", "m", "w", "x", "hf", "fh", "mf", "fm", "mw", "wm",
  "senior", "junior", "sr", "jr", "confirme", "confirmee", "experimente", "experimentee", "medior",
  "mid", "level", "cdi", "cdd", "freelance", "remote", "teletravail", "hybrid", "hybride", "stage",
  "intern", "internship", "stagiaire", "alternant", "alternante", "alternance", "apprenti", "apprentie",
]);

/** French (and spelling) variants folded onto one English form. */
const SAME_WORD: Record<string, string> = {
  developpeur: "developer", developpeuse: "developer", dev: "developer", programmer: "developer", engineer: "developer",
  ingenieur: "developer", ingenieure: "developer", engineering: "developer", ingenierie: "developer",
  development: "developer", developpement: "developer",
  architecte: "architect", analyste: "analyst", administrateur: "administrator", administratrice: "administrator",
  testeur: "tester", testeuse: "tester", donnee: "data", donnees: "data", logiciel: "software", logiciels: "software",
  reseau: "network", reseaux: "network", securite: "security", cybersecurite: "cybersecurity", systeme: "system",
  chef: "manager", responsable: "manager", gestionnaire: "manager", projet: "project", produit: "product",
  directeur: "director", directrice: "director", consultante: "consultant", technicien: "technician",
  technicienne: "technician", commercial: "sales", commerciale: "sales", comptable: "accountant",
  infrastructure: "infrastructure", cloud: "cloud", applicatif: "application", application: "application",
};

const SPLIT_WORD: Record<string, string[]> = {
  fullstack: ["full", "stack"], frontend: ["front", "end"], backend: ["back", "end"],
};

function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function wordsOf(text: string): string[] {
  return fold(text)
    .replace(/\((?:[hfmwx]\s*\/\s*[hfmwx](?:\s*\/\s*[hfmwx])?)\)/g, " ")
    .split(/[^a-z0-9+#]+/)
    .flatMap((w) => SPLIT_WORD[w] ?? [w])
    .filter(Boolean)
    .map((w) => {
      const base = w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;
      return SAME_WORD[w] ?? SAME_WORD[base] ?? base;
    });
}

/** The job title's meaningful words, in their common form. */
export function roleTitleWords(title: string, location = ""): string[] {
  const place = new Set(wordsOf(location));
  return [...new Set(wordsOf(title).filter((w) => !TITLE_STOPWORDS.has(w) && !place.has(w) && w.length >= 2))];
}

const RECRUITER = /\b(?:recruit\w*|talent acquisition|talent partner|sourcer|sourcing specialist|headhunter|recrut\w*|charge(?:e)? de recrutement|chasseu(?:r|se) de tetes|ressources humaines|human resources|hr business partner|staffing)\b/;
const STUDENT = /\b(?:student|etudiant\w*|stagiaire|intern|internship|alternan\w*|apprenti\w*|en alternance|bootcamp|graduate student|phd candidate|doctorant\w*|eleve ingenieur)\b/;
const ROLE_IS_ENTRY = /\b(?:intern\w*|stage|stagiaire|alternan\w*|apprenti\w*|junior|graduate|debutant\w*|jeune diplome)\b/;

/** How many of the role's words a result must show: all of one or two, two
 *  of three, half of four or more. */
function wordsNeeded(count: number): number {
  return count <= 2 ? count : count === 3 ? 2 : Math.ceil(count / 2);
}

type RoleBrief = Pick<JobAnalysis, "title" | "seniority" | "requiredSkills" | "location"> & { titleVariants?: string[] };

/** True when a text shows enough of the title's (or an approved variant's) words. */
function showsTitle(words: Set<string>, jd: RoleBrief): boolean {
  return [jd.title, ...(jd.titleVariants ?? [])].some((title) => {
    const roleWords = roleTitleWords(title, jd.location ?? "");
    return roleWords.length > 0 && roleWords.filter((w) => words.has(w)).length >= wordsNeeded(roleWords.length);
  });
}

/** True when a text names the role (its title or an approved variant). */
export function textShowsRole(text: string, jd: RoleBrief): boolean {
  return showsTitle(new Set(wordsOf(text)), jd);
}

/** Title words that name no trade on their own ("Ingénieur", "Manager"). */
const GENERIC_ROLE_WORDS = new Set(["developer", "manager", "consultant", "specialist", "expert", "lead", "head", "officer", "technician", "director"]);

/**
 * How closely a job title matches the role: "full" (the title's words, or an
 * approved variant's), "close" (the trade word without the rest: "SRE /
 * Cloud DevOps" for "Ingénieur DevOps"), or "none".
 */
export function roleMatch(text: string, jd: RoleBrief): "full" | "close" | "none" {
  const words = new Set(wordsOf(text));
  if (showsTitle(words, jd)) return "full";
  const close = [jd.title, ...(jd.titleVariants ?? [])].some((title) => {
    const trade = roleTitleWords(title, jd.location ?? "").filter((w) => !GENERIC_ROLE_WORDS.has(w));
    return trade.length > 0 && trade.every((w) => words.has(w));
  });
  return close ? "close" : "none";
}

/** What a result's experience list and the person's own words show about
 *  the role. Years are lower bounds: a result shows part of a profile. */
export interface RoleHistory {
  /** Jobs whose title names the role, as the page lists them (newest first). */
  roleJobs: ExperienceEntry[];
  /** A job the person still has names the role. */
  current: boolean;
  /** Years in the role (dated jobs, or "10 ans en tant qu'ingénieur DevOps"). */
  inRole: number | null;
  /** Years of professional experience: every dated job but internships, or
   *  "15 ans d'expérience". At least `inRole`. */
  total: number | null;
  /** The person's own words that gave a number of years. */
  claim?: string;
  /** Those words name the role ("10 ans en tant qu'ingénieur DevOps"). */
  claimNamesRole: boolean;
  /** The job the person has now is an internship or apprenticeship. */
  currentInternship: boolean;
}

const INTERNSHIP = /\b(?:intern\w*|stage|stagiaire|alternan\w*|apprenti\w*|work student|werkstudent)\b/;
const years = (months: number) => Math.floor((months / 12) * 10) / 10;

export function roleHistory(lead: Pick<WebLead, "experience" | "yearsClaims">, jd: RoleBrief): RoleHistory {
  const jobs = lead.experience ?? [];
  const internship = (job: ExperienceEntry) => INTERNSHIP.test(fold(job.title));
  // An internship in the role is not experience in it.
  const roleJobs = jobs.filter((job) => textShowsRole(job.title, jd) && !internship(job));
  const work = jobs.filter((job) => !internship(job));
  const roleClaims = (lead.yearsClaims ?? []).filter((c) => textShowsRole(c.about, jd));
  const experienceClaims = (lead.yearsClaims ?? []).filter((c) => c.experience);
  const claimedInRole = Math.max(0, ...roleClaims.map((c) => c.years));
  const claimedTotal = Math.max(0, ...experienceClaims.map((c) => c.years));
  const datedInRole = roleJobs.length ? years(monthsCovered(roleJobs)) : 0;
  const datedTotal = work.length ? years(monthsCovered(work)) : 0;
  const inRole = Math.max(claimedInRole, datedInRole);
  const total = Math.max(inRole, claimedTotal, datedTotal);
  const claim = [...roleClaims, ...experienceClaims].sort((a, b) => b.years - a.years)[0]?.quote;
  return {
    roleJobs, current: roleJobs.some((job) => job.current), inRole: inRole || null, total: total || null, ...(claim ? { claim } : {}),
    claimNamesRole: roleClaims.length > 0, currentInternship: jobs.some((job) => job.current && internship(job)),
  };
}

/** A search that names the role (its title or an approved variant). */
export function queryNamesRole(query: string, jd: RoleBrief): boolean {
  return showsTitle(new Set(wordsOf(query)), jd);
}

/** A search for the exact title phrase ("Ingénieur DevOps" in quotes) plus
 *  a place: the engine matched that phrase on the page itself. */
function exactRoleAndPlaceSearch(query: string, jd: RoleBrief): boolean {
  const quoted = [...query.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
  const exact = quoted.some((phrase) => showsTitle(new Set(wordsOf(phrase)), jd));
  const unquoted = query.replace(/"[^"]*"|\([^)]*\)/g, " ").trim();
  return exact && /\p{L}{3,}/u.test(unquoted);
}

/** Searches for the role a result came back from before it counts as
 *  evidence on its own: two, or one exact-title search with a place. */
const ROLE_SEARCHES_NEEDED = 2;

export function linkedInLeadRelevance(
  lead: Pick<WebLead, "title" | "company" | "snippet" | "matchedQueries" | "experience" | "yearsClaims">,
  jd: RoleBrief,
): LeadVerdict {
  const headline = fold(lead.title);
  const text = `${lead.title} ${lead.company} ${lead.snippet}`.trim();
  const all = fold(text);
  const roleTitle = fold(jd.title);
  if (RECRUITER.test(headline) && !RECRUITER.test(roleTitle)) {
    return { ok: false, reason: "Recruiter profile, not a candidate" };
  }
  const entryRole = jd.seniority === "Junior" || ROLE_IS_ENTRY.test(roleTitle);
  if (!entryRole && STUDENT.test(headline)) {
    return { ok: false, reason: "Student or intern profile" };
  }
  const headlineShowsRole = textShowsRole(lead.title, jd);
  if (headlineShowsRole) return { ok: true };
  // The experience list: a current job in the role confirms it; a past one
  // too, said as such (the headline shows another job, or none).
  const history = roleHistory(lead, jd);
  if (!entryRole && !lead.title.trim() && history.currentInternship && !history.current) {
    return { ok: false, reason: "Student or intern profile" };
  }
  if (history.current || history.claimNamesRole) return { ok: true };
  const past = history.roleJobs[0];
  if (past) {
    const now = lead.title.trim() ? `; the headline now reads "${lead.title.trim()}"` : "";
    return { ok: true, pastRole: `Past role: ${experienceLine(past)}${now}.` };
  }
  if (showsTitle(new Set(wordsOf(text)), jd)) return { ok: true };
  const required = jd.requiredSkills.filter((s) => s.trim());
  const skillHits = skillsObservedIn(text, required).length;
  if (required.length > 0 && skillHits >= Math.min(2, required.length)) return { ok: true };
  // LinkedIn often titles a page "Name - Company" with no headline. When the
  // result shows no job at all but came back from several searches for the
  // role, the page names the role somewhere: keep it, said as such, unless
  // its text reads as a recruiter or a student.
  const roleQueries = (lead.matchedQueries ?? []).filter((q) => queryNamesRole(q, jd));
  const roleSearches = roleQueries.length;
  const exactWithPlace = roleQueries.some((q) => exactRoleAndPlaceSearch(q, jd));
  const enough = roleSearches >= ROLE_SEARCHES_NEEDED || (exactWithPlace && Boolean(lead.company.trim()));
  if (!lead.title.trim() && enough && !RECRUITER.test(all) && (entryRole || !STUDENT.test(all))) {
    const evidence = `${roleSearches === 1 ? "a search" : `${roleSearches} searches`} for the role (${roleQueries[0]})`;
    return { ok: true, unconfirmed: `Role to verify: the result does not show the job; the profile came back from ${evidence}. Check the profile.` };
  }
  if (!lead.title.trim() && !lead.snippet.trim()) {
    return { ok: false, reason: "No headline to check against the role" };
  }
  return { ok: false, reason: lead.title.trim() ? "Headline does not match the role" : "No job shown in the result" };
}
