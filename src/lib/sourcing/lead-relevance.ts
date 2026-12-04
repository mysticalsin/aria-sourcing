// Does a LinkedIn search result look like a candidate for this role?
//
// A web search for "Data Engineer Paris" returns data engineers, but also
// recruiters hiring data engineers, students, data analysts and people whose
// page only shows a name and an employer. Those results used to become
// candidates and fill the list with poor matches. A result is kept when its
// own text (headline, company, the text Claude cited) shows the role:
// - the job title's words (French and English forms count as the same word,
//   "Développeur" = "Developer", "Ingénieur" = "Engineer"), or
// - at least two of the brief's required skills (one when it lists one).
// Recruiters and students are left out unless the role itself is one.
// Only text the result contains is used; nothing is inferred.

import type { JobAnalysis } from "@/lib/types";
import { skillsObservedIn } from "./skill-evidence";
import type { WebLead } from "./web-leads";

/** `unconfirmed`: kept although the result text does not show the role
 *  (see the role-search rule below); the reason is shown on the profile. */
export type LeadVerdict = { ok: true; unconfirmed?: string } | { ok: false; reason: string };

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

type RoleBrief = Pick<JobAnalysis, "title" | "seniority" | "requiredSkills" | "location"> & { titleVariants?: string[]; targetCompanies?: string[] };

/** The result names a target company as the employer and came back from the
 *  search for that company: the page shows the trade next to that employer. */
function targetCompanySearch(lead: Pick<WebLead, "company" | "matchedQueries">, jd: RoleBrief): string | null {
  const company = fold(lead.company).trim();
  if (!company) return null;
  for (const target of jd.targetCompanies ?? []) {
    const t = fold(target).trim();
    if (t.length < 2 || !(company === t || company.startsWith(`${t} `) || company.includes(` ${t}`) || company.includes(t))) continue;
    const query = (lead.matchedQueries ?? []).find((q) => fold(q).includes(t));
    if (query) return query;
  }
  return null;
}

/** True when a text shows enough of the title's (or an approved variant's) words. */
function showsTitle(words: Set<string>, jd: RoleBrief): boolean {
  return [jd.title, ...(jd.titleVariants ?? [])].some((title) => {
    const roleWords = roleTitleWords(title, jd.location ?? "");
    return roleWords.length > 0 && roleWords.filter((w) => words.has(w)).length >= wordsNeeded(roleWords.length);
  });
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
  lead: Pick<WebLead, "title" | "company" | "snippet" | "matchedQueries">,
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
  const companyQuery = targetCompanySearch(lead, jd);
  const enough = roleSearches >= ROLE_SEARCHES_NEEDED || (exactWithPlace && Boolean(lead.company.trim())) || Boolean(companyQuery);
  if (!lead.title.trim() && enough && !RECRUITER.test(all) && (entryRole || !STUDENT.test(all))) {
    const evidence = companyQuery && roleSearches === 0
      ? `the search for a target company (${companyQuery})`
      : `${roleSearches === 1 ? "a search" : `${roleSearches} searches`} for the role (${roleQueries[0] ?? companyQuery})`;
    return { ok: true, unconfirmed: `Role to verify: the result does not show the job; the profile came back from ${evidence}. Check the profile.` };
  }
  if (!lead.title.trim() && !lead.snippet.trim()) {
    return { ok: false, reason: "No headline to check against the role" };
  }
  return { ok: false, reason: lead.title.trim() ? "Headline does not match the role" : "No job shown in the result" };
}
