// The searches a LinkedIn web-search run asks Claude to make, built here and
// not left to the model: the operator's reviewed query, then the role's title
// (and the title variants a person approved) with the place written the way
// LinkedIn members write it ("Paris", "Île-de-France"), then title + key
// skills. Search engines read plain phrases better than a LinkedIn Recruiter
// boolean, so these are short: a quoted title, a skill or two, a place.
//
// Up to two searches look at experience rather than headlines: people write
// their past in their own words ("10 ans en tant qu'ingénieur DevOps", "8
// years as a DevOps Engineer"), on pages whose headline shows another job or
// none.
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

/** A French job title ("Ingénieur DevOps", "Chef de projet"). */
const FRENCH_TITLE = /[àâçéèêëîïôûùüÿœ]|(?:^|\s)(?:chef|responsable|administrateur|administratrice|technicien|technicienne|analyste|architecte|directeur|directrice|gestionnaire|consultante|charg[ée]e?)(?=\s|$)/i;

/** Searches for people who describe their experience in the role in their
 *  own words, in the language of the brief's title (the first): "en tant
 *  qu'ingénieur DevOps" for a French one, "as a DevOps Engineer" for an
 *  English one, for the title and the first variant in that language, with
 *  the place. The other language is left out: "as a DevOps Engineer" Lyon
 *  returned people abroad and a man named Lyon (shift 477). */
export function experienceQueries(titles: string[], place: string): string[] {
  const where = place ? ` ${clean(place, 60)}` : "";
  const french = Boolean(titles[0] && FRENCH_TITLE.test(titles[0]));
  return titles
    .filter((t) => FRENCH_TITLE.test(t) === french)
    .slice(0, 2)
    .map((t) => {
      if (!french) return `"as ${/^[aeiou]/i.test(t) ? "an" : "a"} ${t}"${where}`;
      const title = t[0]!.toLowerCase() + t.slice(1);
      return `"en tant ${/^[aeiouyàâéèêëîïôûùü]/i.test(title) ? `qu'${title}` : `que ${title}`}"${where}`;
    });
}

/**
 * Searches for people who state their years in the job, from the brief's
 * minimum: "plus de 10 ans en tant qu'ingénieur DevOps", "15 ans
 * d'expérience comme ingénieur DevOps" ("10 years as a DevOps Engineer").
 * A profile that hides its job titles from the public page still shows
 * what its owner wrote (about text, posts): shift 477, the owner's own page
 * names his trade only in a post ("Après plus de 10 ans en tant
 * qu'ingénieur DevOps"). In the brief title's language.
 */
export function seniorityQueries(title: string, place: string, minYears: number | null | undefined): string[] {
  if (!title) return [];
  const where = place ? ` ${clean(place, 60)}` : "";
  const french = FRENCH_TITLE.test(title);
  const phrase = french ? title[0]!.toLowerCase() + title.slice(1) : title;
  const years = typeof minYears === "number" && minYears >= 3 && minYears <= 30 ? Math.round(minYears) : null;
  const queries: string[] = [];
  if (years) queries.push(french ? `"${years} ans" "${phrase}"${where}` : `"${years} years" "${phrase}"${where}`);
  queries.push(french ? `"ans d'expérience" "${phrase}"${where}` : `"years of experience" "${phrase}"${where}`);
  return queries;
}

export interface SearchPlanInput {
  reviewedQuery: string;
  jd: Pick<JobAnalysis, "title" | "requiredSkills" | "location" | "locationType" | "regions"> & {
    minYearsExperience?: number | null;
    titleVariants?: string[];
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
  // The experience searches run every time (a "Title City" search ranks a
  // page without that headline too low); the other variants rotate.
  // The role in the person's own words, then their stated years, then the
  // first approved variant in the brief's language.
  const own = experienceQueries(titles, places[0] ?? "");
  const seniority = seniorityQueries(titles[0] ?? "", places[0] ?? "", jd.minYearsExperience);
  const experience = [own[0], seniority[0], own[1], seniority[1]].filter((q): q is string => Boolean(q));
  const unique = [...new Set([...experience, ...variants].map((q) => q.trim()))].filter((q) => q && q !== input.reviewedQuery.trim());
  const fixed = unique.filter((q) => experience.includes(q));
  const rest = unique.filter((q) => !experience.includes(q));
  const shift = rest.length ? (input.offset ?? 0) % rest.length : 0;

  const jobSeekerSearches = jobSeekerQueries(jd.title, places[0] ?? "");
  const room = Math.max(1, input.budget - jobSeekerSearches.length - 1);
  // A small budget keeps room for a rotating variant, so runs differ.
  const kept = [...fixed.slice(0, Math.max(1, Math.floor(room / 2))), ...rest.slice(shift), ...rest.slice(0, shift)];
  return { searches: [input.reviewedQuery.trim(), ...kept.slice(0, room)].filter(Boolean), jobSeekerSearches };
}

/** Earlier LinkedIn web-search runs that added people to this campaign: the
 *  next run starts its search variants further on. */
export function previousWebSearchRuns(candidates: Pick<Candidate, "campaignId" | "sourcePlatform" | "sourceRunId">[], campaignId: string): number {
  return new Set(candidates
    .filter((c) => c.campaignId === campaignId && c.sourcePlatform === "LinkedIn" && c.sourceRunId)
    .map((c) => c.sourceRunId)).size;
}
