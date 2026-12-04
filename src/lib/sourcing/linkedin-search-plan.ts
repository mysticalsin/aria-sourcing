// The searches a LinkedIn web-search run asks Claude to make, built here and
// not left to the model: the operator's reviewed query, then the role's title
// (and the title variants a person approved) with the place written the way
// LinkedIn members write it ("Paris", "Île-de-France"), then title + key
// skills. Search engines read plain phrases better than a LinkedIn Recruiter
// boolean, so these are short: a quoted title, a skill or two, a place.
//
// Each run starts at a different point of the variant list (`offset`), so a
// second run on the same campaign meets new people instead of the same first
// page again.

import type { Candidate, JobAnalysis } from "@/lib/types";
import { geoTargetForJob } from "@/lib/geo/target";
import { countryName, placeSearchLabels, townsAround } from "@/lib/geo/places";

/** Level words a brief puts in a title but most people leave out of their
 *  headline: a quoted "Ingénieur DevOps Senior" would miss most of them. */
const LEVEL_WORDS = /(?:^|\s)(?:senior|junior|sr\.?|jr\.?|confirm[ée]e?s?|exp[ée]riment[ée]e?s?|d[ée]butant(?:e)?|mid-level|medior)(?=\s|$)/giu;

/** The role title as a search phrase: no "(H/F)" aside, quotes or level word. */
export function searchableRole(role: string): string {
  const base = role.replace(/\([^)]*\)/g, " ").replace(/["“”]/g, " ").replace(/\s+/g, " ").trim();
  const withoutLevel = ` ${base} `.replace(LEVEL_WORDS, " ").replace(/\s+/g, " ").trim();
  return (withoutLevel || base).slice(0, 80);
}

const clean = (text: string, max: number) => text.replace(/["“”]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** How the search area is written in a query, best first. */
export function placePhrases(jd: Pick<JobAnalysis, "location" | "locationType" | "regions"> & { searchRadiusKm?: number | null }): string[] {
  const target = geoTargetForJob(jd);
  if (!target) return [clean(jd.location ?? "", 60)].filter(Boolean);
  const phrases = target.places.flatMap(({ place }) => placeSearchLabels(place));
  if (target.countries.length <= 3) phrases.push(...target.countries.map(countryName));
  return [...new Set(phrases.map((p) => clean(p, 60)).filter(Boolean))].slice(0, 3);
}

function nearbyTowns(jd: Pick<JobAnalysis, "location" | "locationType" | "regions"> & { searchRadiusKm?: number | null }): string[] {
  const target = geoTargetForJob(jd);
  const first = target?.places[0];
  if (!first || first.place.kind !== "city" || typeof first.place.lat !== "number" || typeof first.place.lon !== "number") return [];
  return townsAround({ lat: first.place.lat, lon: first.place.lon, country: first.place.country, label: first.place.label }, Math.max(first.radiusKm, 15));
}

/** The approximate searcher location given to the web search tool, so the
 *  search engine ranks local results first. Only countries the search
 *  provider is known to localise. */
const LOCALISED_COUNTRIES = new Set(["AR", "AU", "AT", "BE", "BR", "CA", "CL", "DK", "FI", "FR", "DE", "HK", "IN", "ID", "IT", "JP", "KR", "MY", "MX", "NL", "NZ", "NO", "PL", "PT", "PH", "SA", "ZA", "ES", "SE", "CH", "TW", "TR", "GB", "US"]);

export function searcherLocation(jd: Pick<JobAnalysis, "location" | "locationType" | "regions"> & { searchRadiusKm?: number | null }):
  { city?: string; country: string } | null {
  const target = geoTargetForJob(jd);
  if (!target) return null;
  const first = target.places[0]?.place;
  if (first && LOCALISED_COUNTRIES.has(first.country)) {
    return first.kind === "city" ? { city: first.label, country: first.country } : { country: first.country };
  }
  const country = target.countries.find((k) => LOCALISED_COUNTRIES.has(k));
  return country && target.countries.length === 1 ? { country } : null;
}

/** The first search of a run, as the operator reviews it: the quoted title,
 *  the first required skill and the place. A LinkedIn Recruiter boolean
 *  ("(A OR B) AND (C) NOT recruiter") reads badly to a web search engine. */
export function defaultWebSearchQuery(jd: Pick<JobAnalysis, "title" | "requiredSkills" | "location" | "locationType" | "regions"> & { searchRadiusKm?: number | null }): string {
  const title = searchableRole(jd.title);
  if (!title) return "";
  const skill = jd.requiredSkills.map((s) => clean(s, 40)).find(Boolean);
  const place = placePhrases(jd)[0];
  return [`"${title}"`, skill, place].filter(Boolean).join(" ").slice(0, 256);
}

/** Title words too generic to search alone ("Ingénieur", "Engineer"). */
const GENERIC_TITLE_WORDS = /^(?:ing[ée]nieure?|engineer|developer|d[ée]veloppeu(?:r|se)|consultante?|specialist|sp[ée]cialiste|expert|manager|responsable|charg[ée]e?|analyst|analyste|technicien(?:ne)?|lead|head|chef|de|du|des|en|of|the|and|et)$/i;

/** The word that names the trade in a title ("DevOps" in "Ingénieur DevOps
 *  Senior"), for searches next to a company name. */
export function tradeWord(title: string): string {
  const words = searchableRole(title).split(/\s+/).filter((w) => w && !GENERIC_TITLE_WORDS.test(w) && !/[\/]/.test(w));
  return words.sort((a, b) => b.length - a.length)[0] ?? searchableRole(title);
}

export interface SearchPlanInput {
  reviewedQuery: string;
  jd: Pick<JobAnalysis, "title" | "requiredSkills" | "location" | "locationType" | "regions"> & {
    titleVariants?: string[];
    targetCompanies?: string[];
    searchRadiusKm?: number | null;
  };
  /** How many searches the run may make in total (job-seeker searches included). */
  budget: number;
  /** Rotates the variants between runs. */
  offset?: number;
}

/** Two searches aimed at people who say they are looking for a job: the
 *  English LinkedIn badge text and the French phrasing. */
export function jobSeekerQueries(role: string, place: string): string[] {
  const title = searchableRole(role);
  if (!title) return [];
  const where = place ? ` ${clean(place, 60)}` : "";
  return [
    `"${title}" ("open to work" OR "opentowork" OR "looking for new opportunities")${where}`,
    `"${title}" ("en recherche" OR "disponible immédiatement" OR "à l'écoute")${where}`,
  ];
}

/** The searches of one run, in the order Claude should make them. */
export function linkedInSearchPlan(input: SearchPlanInput): { searches: string[]; jobSeekerSearches: string[] } {
  const { jd } = input;
  const titles = [...new Set([jd.title, ...(jd.titleVariants ?? [])].map(searchableRole).filter(Boolean))].slice(0, 4);
  const places = placePhrases(jd);
  const skills = jd.requiredSkills.map((s) => clean(s, 40)).filter(Boolean).slice(0, 3);
  const where = (i: number) => (places[i] ? ` ${places[i]}` : "");

  const variants: string[] = [];
  for (const title of titles) variants.push(`"${title}"${where(0)}`);
  // The same words without quotes: "DevOps Engineer at X, Lyon" or
  // "Ingénieur Cloud et DevOps" match it, not the exact phrase.
  if (titles[0] && titles[0].includes(" ")) variants.push(`${titles[0]}${where(0)}`);
  for (const title of titles.slice(0, 2)) if (places[1]) variants.push(`"${title}"${where(1)}`);
  if (titles[0] && skills.length >= 2) variants.push(`"${titles[0]}" ${skills[0]} ${skills[1]}${where(0)}`);
  for (const [i, skill] of skills.entries()) {
    const title = titles[i % Math.max(1, titles.length)];
    if (title) variants.push(`"${title}" ${skill}${where(i % Math.max(1, places.length))}`);
  }
  // The towns of the area people write on their profile instead of the city:
  // each returns other people than "Title City".
  for (const [i, town] of nearbyTowns(jd).entries()) {
    const title = titles[i % Math.max(1, Math.min(2, titles.length))];
    if (title) variants.push(`"${title}" ${town}`);
  }
  // Target companies come first: they are what the recruiter asked for, and
  // a rare company name finds people a "Title City" search ranks too low.
  const trade = tradeWord(jd.title);
  const companies = (jd.targetCompanies ?? []).map((c) => clean(c, 60)).filter(Boolean).slice(0, 4)
    .map((company) => `"${trade}" ${company}${where(0)}`);
  const unique = [...new Set([...companies, ...variants].map((q) => q.trim()))].filter((q) => q && q !== input.reviewedQuery.trim());
  // Company searches always run; the other variants rotate between runs.
  const fixed = unique.filter((q) => companies.includes(q));
  const rest = unique.filter((q) => !companies.includes(q));
  const shift = rest.length ? (input.offset ?? 0) % rest.length : 0;
  const rotated = [...fixed, ...rest.slice(shift), ...rest.slice(0, shift)];

  const jobSeekerSearches = jobSeekerQueries(jd.title, places[0] ?? "");
  const room = Math.max(1, input.budget - jobSeekerSearches.length - 1);
  return { searches: [input.reviewedQuery.trim(), ...rotated.slice(0, room)].filter(Boolean), jobSeekerSearches };
}

/** Earlier LinkedIn web-search runs that added people to this campaign: the
 *  next run starts its search variants further on. */
export function previousWebSearchRuns(candidates: Pick<Candidate, "campaignId" | "sourcePlatform" | "sourceRunId">[], campaignId: string): number {
  return new Set(candidates
    .filter((c) => c.campaignId === campaignId && c.sourcePlatform === "LinkedIn" && c.sourceRunId)
    .map((c) => c.sourceRunId)).size;
}
