// Real candidate discovery for platforms with no free structured search API
// (LinkedIn, Stack Overflow, Dribbble, Behance). READ-ONLY: reuses the existing
// compliant web_search tool (src/lib/ai/web-tools.ts) — honest bot User-Agent, no
// login/cookies/stealth, SSRF-guarded — scoped with a `site:` filter per platform.
//
// Honest limitation: search results give a title/url/snippet, not a structured
// profile. Name and current title are best-effort, extracted from the result text
// or the profile URL slug when parsing fails — never fabricated. Email is always
// blank; finding it is a separate enrichment step (same policy as GitHub sourcing).

import type { JobSeekingSignal, SourcePlatform } from "@/lib/types";
import { isPlaceOnly, resolvePlace } from "@/lib/geo/places";
import { detectJobSeeking } from "./job-seeking";
import { readExperience, readYearsClaims, type ExperienceEntry, type YearsClaim } from "./experience-evidence";
import { clip, wellFormed } from "@/lib/utils";

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
  /** Country of the LinkedIn address the result came from
   *  (fr.linkedin.com -> "FR"), kept after the URL is made canonical. */
  countryHint?: string;
  /** The searches that returned this result. */
  matchedQueries?: string[];
}

export interface WebLead {
  name: string;
  title: string;
  company: string;
  url: string;
  snippet: string;
  /** Only when the result text itself names a place ("Greater Paris
   *  Metropolitan Region", "Location: Lyon"); never guessed. */
  location?: string;
  /** The result text says the person is looking for a job or open to offers. */
  jobSeeking?: JobSeekingSignal;
  /** See SearchHit.countryHint. */
  countryHint?: string;
  /** See SearchHit.matchedQueries. */
  matchedQueries?: string[];
  /** Jobs the result text shows with their dates, current and past
   *  (experience-evidence.ts); the whole cited text is read, not only the
   *  300-character snippet. */
  experience?: ExperienceEntry[];
  /** "10 ans en tant qu'ingénieur DevOps", "15 years of experience". */
  yearsClaims?: YearsClaim[];
}

/** Platforms real-sourced via a site:-scoped web search rather than a dedicated API. */
export type WebSearchPlatform = "LinkedIn" | "Stack Overflow" | "Dribbble" | "Behance";

const WEB_SEARCH_PLATFORMS = new Set<SourcePlatform>(["LinkedIn", "Stack Overflow", "Dribbble", "Behance"]);

/** True for platforms sourced through the web-search discovery path in this module. */
export function isWebSearchPlatform(platform: SourcePlatform): platform is WebSearchPlatform {
  return WEB_SEARCH_PLATFORMS.has(platform);
}

const PLATFORM_DOMAINS: Record<WebSearchPlatform, string> = {
  LinkedIn: "linkedin.com/in",
  "Stack Overflow": "stackoverflow.com/users",
  Dribbble: "dribbble.com",
  Behance: "behance.net",
};

const TITLE_SUFFIX_PATTERNS: Record<WebSearchPlatform, RegExp> = {
  LinkedIn: /\s*[|\-]\s*LinkedIn\s*$/i,
  "Stack Overflow": /\s*[|\-]\s*Stack Overflow\s*$/i,
  // Dribbble/Behance commonly read "Name on Dribbble" with no leading | or -,
  // unlike LinkedIn/Stack Overflow — so that delimiter is optional here.
  Dribbble: /\s*(?:[|\-]\s*)?(on\s+)?Dribbble('s)?(\s+profile)?\s*$/i,
  Behance: /\s*(?:[|\-]\s*)?(on\s+)?Behance('s)?(\s+profile)?\s*$/i,
};

/** Scope a base boolean/keyword query (e.g. campaign.sourcingStrategy.linkedinBoolean) to one platform. */
export function buildWebQuery(platform: WebSearchPlatform, baseQuery: string): string {
  return `site:${PLATFORM_DOMAINS[platform]} ${baseQuery}`.trim();
}

/** Add the platform site: scope once, preserving callers that already sent it. */
export function ensureWebQueryScope(platform: WebSearchPlatform, query: string): string {
  const trimmed = query.trim();
  const siteScope = `site:${PLATFORM_DOMAINS[platform]}`;
  return trimmed.toLowerCase().includes(siteScope.toLowerCase()) ? trimmed : buildWebQuery(platform, trimmed);
}

function titleCase(words: string): string {
  return words
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(" ");
}

/** Best-effort name from a profile URL slug, e.g. dribbble.com/jane-doe-42 -> "Jane Doe". */
function nameFromSlug(url: string): string {
  try {
    const segments = new URL(url).pathname.split("/").filter(Boolean);
    const slug = segments[segments.length - 1] ?? "";
    const cleaned = slug.replace(/-[a-f0-9]{4,}$/i, "").replace(/[-_]+/g, " ").trim();
    return cleaned ? titleCase(cleaned) : "";
  } catch {
    return "";
  }
}

/** A raw url-slug ("jane-doe-4471"), not prose — prefer the title-cased slug over this. */
function looksLikeSlug(s: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(s);
}

/**
 * Extract a best-effort lead from one search hit. Never throws, never fabricates —
 * falls back to the URL slug or the raw (truncated) title when structured parsing
 * doesn't find a clean "Name - Title - Company" pattern.
 */
export function extractLead(hit: SearchHit, platform: WebSearchPlatform): WebLead {
  const cleanedTitle = wellFormed(hit.title).replace(TITLE_SUFFIX_PATTERNS[platform], "").trim();
  // "#OpenToWork" / "En recherche active" segments say the person is looking;
  // they are neither a title nor a company (the signal is kept below).
  const parts = cleanedTitle
    .split(/\s+-\s+/)
    .map((p) => p.replace(OPEN_TO_WORK_TAG, " ").replace(/[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u{FE0F}\u{200D}]/gu, " ")
      .replace(/\*\*/g, "").replace(/\s+/g, " ").replace(/^[\s|·,]+|[\s|·,]+$/g, "").trim())
    .filter((p, i) => Boolean(p) && (i === 0 || !isAvailabilityMarker(p)));
  // Common LinkedIn/profile title shape: "Name - Title - Company". Take what's there;
  // never invent a company or title the result text doesn't actually contain. When the
  // leading segment is itself a raw slug (search engine had no real title to show),
  // prefer the title-cased URL slug over dumping the slug in as a "name".
  const rawName = parts[0];
  const name =
    (rawName && !looksLikeSlug(rawName) ? rawName : nameFromSlug(hit.url)) ||
    rawName ||
    clip(cleanedTitle, 60) ||
    "Unknown";
  let title = parts[1] ?? "";
  let company = parts[2] ?? "";
  // "Name - X": LinkedIn shows the current company there when the profile has
  // no public headline, so X is a title only if it reads like one.
  if (parts.length === 2 && !looksLikeJobTitle(title)) {
    company = title;
    title = "";
  }
  // "Senior Engineer at Acme" / "Ingénieur chez Acme"
  const atCompany = !company ? /^(.+?)\s+(?:at|chez|@)\s+(.+)$/i.exec(title) : null;
  if (atCompany) {
    title = atCompany[1]!.trim();
    company = atCompany[2]!.trim();
  }
  // LinkedIn puts the member's location where a company would be when the
  // profile shows no employer: keep it as a location, not a company.
  let location = "";
  if (company && looksLikeLocation(company)) {
    location = company;
    company = "";
  }
  if (title && looksLikeLocation(title)) {
    location ||= title;
    title = "";
  }
  // A bio sentence in the headline slot ("As an expert in ... · Location:
  // Paris.") is not a job title; its stated location still counts.
  if (title && (/^(?:i|i'm|i am|my|we|as an?)\b/i.test(title) || title.length > 100 || /\blocation\s*:/i.test(title))) {
    location ||= locationFromText(title);
    title = "";
  }
  const snippet = cleanSnippet(hit.snippet);
  // The page text a person reads; its structured data is read apart below.
  const readable = withoutStructuredData(snippet);
  location ||= locationFromText(readable) || placeInText(readable);
  // The jobs the page lists, past ones included. The current one gives the
  // title, employer and place a "Name - Company" page leaves out.
  const experience = platform === "LinkedIn" ? readExperience(snippet) : [];
  const yearsClaims = platform === "LinkedIn" ? readYearsClaims(snippet) : [];
  const now = experience.find((e) => e.current);
  const data = platform === "LinkedIn" ? structuredProfile(snippet) : {};
  if (!location && data.locality) location = data.locality;
  if (now) {
    const ownTitle = now.company ? now.title
      : company && now.title.endsWith(` ${company}`) ? now.title.slice(0, -company.length - 1).trim() : "";
    if (!title && ownTitle && looksLikeJobTitle(ownTitle)) title = ownTitle;
    if (!company && now.company) company = now.company;
    if (!location && now.place) location = `${now.place} (current job)`;
  }
  if (!title && data.jobTitle && looksLikeJobTitle(data.jobTitle)) title = data.jobTitle;
  if (!company && data.employer) company = data.employer;
  if (!location && data.employerPlace && isPlaceOnly(data.employerPlace)) location = `${data.employerPlace} (current job)`;
  // No headline in the title: use the snippet's first sentence only when it
  // reads like a job title; a bio sentence or a list of "similar profiles" is
  // not a headline.
  if (!title) title = headlineFromSnippet(readable);
  const lead: WebLead = { name: clip(name, 160), title: clip(title, 200), company: clip(company, 160), url: hit.url, snippet: clip(readable, 300) };
  if (location) lead.location = clip(location, 120);
  const jobSeeking = detectJobSeeking(`${hit.title.replace(TITLE_SUFFIX_PATTERNS[platform], "")} · ${snippet}`);
  if (jobSeeking) lead.jobSeeking = jobSeeking;
  if (hit.countryHint) lead.countryHint = hit.countryHint;
  if (hit.matchedQueries?.length) lead.matchedQueries = hit.matchedQueries;
  if (experience.length) lead.experience = experience.slice(0, 12);
  if (yearsClaims.length) lead.yearsClaims = yearsClaims;
  return lead;
}

/** Search-result text without markdown headings, bullets, emoji and the
 *  "Other similar profiles" block LinkedIn appends to a public page. */
/** Text before the page's sidebar of other people's cards ("Jane Doe
 *  Ingénieur DevOps Bron Connect · John Roe ..."): the card before the first
 *  "Connect" is someone else too, so the cut goes back to the separator
 *  before it, or drops everything when there is none. */
function withoutPeopleCards(text: string): string {
  const marker = /\s(?:Connect|Se connecter|Suivre|Follow|View profile|Voir le profil)\s*(?:·|$)/.exec(text);
  if (!marker) return text;
  const before = text.slice(0, marker.index);
  const cut = Math.max(before.lastIndexOf(" · "), before.lastIndexOf(". "), before.lastIndexOf("… "), before.lastIndexOf(" | "));
  return cut > 0 ? before.slice(0, cut) : "";
}

export function cleanSnippet(text: string): string {
  return withoutPeopleCards(wellFormed(text)
    .split(/#{1,6}\s*(?:other similar profiles|people also viewed|explore more posts)/i)[0]!)
    .replace(/^\s*#{1,6}\s*/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u{FE0F}\u{200D}]/gu, "")
    // Markdown emphasis and LinkedIn's signed-in banner are not profile text.
    .replace(/\*\*|__|`/g, "")
    .replace(/\bWelcome back\b\s*/gi, "")
    .replace(/\\\|/g, "|")
    .replace(/\s+/g, " ")
    .trim();
}

/** The schema.org data a LinkedIn page carries, as Claude quotes it:
 *  {"name":"…","jobTitle":["Ingénieur DevOps"],"worksFor":[{"name":"Groupe
 *  SNCF","location":"Greater Lyon Area"}],"address":{"addressLocality":
 *  "Lyon"}}. A quote is cut at about 150 characters, so each field is read
 *  on its own; `worksFor` lists the current employers. */
export function structuredProfile(text: string): { jobTitle?: string; employer?: string; employerPlace?: string; locality?: string } {
  const value = (pattern: RegExp, from: string) => pattern.exec(from)?.[1]?.trim();
  const worksFor = /"worksFor"\s*:\s*\[\s*\{([^{}\]]{0,400})/.exec(text)?.[1] ?? "";
  const out = {
    jobTitle: value(/"jobTitle"\s*:\s*\[?\s*"([^"\\]{2,120})"/, text),
    employer: value(/"name"\s*:\s*"([^"\\]{1,120})"/, worksFor),
    employerPlace: value(/"location"\s*:\s*"([^"\\]{1,120})"/, worksFor),
    locality: value(/"addressLocality"\s*:\s*"([^"\\]{1,120})"/, text),
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v)) as typeof out;
}

/** Result text to show: the structured-data part of each quote left out. */
function withoutStructuredData(text: string): string {
  return text.split(" · ")
    .map((part) => {
      const at = part.search(/\{\s*"[\w@]+"\s*:/);
      return at < 0 ? part : part.slice(0, at).replace(/[\s.…]+$/, "").trim();
    })
    .filter(Boolean)
    .join(" · ");
}

/** A place written anywhere in result text the way LinkedIn writes it:
 *  "Greater Lyon Area", "Lyon et périphérie", "Région de Paris",
 *  "Brindas, Auvergne-Rhône-Alpes, France". */
// Words are letters and apostrophes; spaces and hyphens only separate them,
// with bounded repetition: no two ways to match the same text (a nested
// "[letters-]+ (?:[ -][letters-]+)*" backtracks exponentially on a long
// hyphenated line and froze a live run, shift 475).
const WORD = "[\\p{Lu}][\\p{L}']*";
const NAME = `${WORD}(?:[ -]${WORD}){0,4}`;
const PLACE_PHRASES = [
  new RegExp(`\\bGreater ${WORD}(?: ${WORD})? (?:Metropolitan )?(?:Area|Region)\\b`, "u"),
  new RegExp(`${NAME} et p[ée]riph[ée]rie`, "u"),
  new RegExp(`\\bR[ée]gion de ${WORD}`, "u"),
  new RegExp(`${NAME}, ${WORD}(?:[ -]\\p{L}[\\p{L}']*){0,4}, (?:France|Belgique|Belgium|Suisse|Switzerland|Luxembourg|Monaco|Maroc|Morocco|Tunisie|Tunisia|Canada|Espagne|Spain|Portugal|Italie|Italy|Allemagne|Germany|United Kingdom|Royaume-Uni|Netherlands|Pays-Bas)\\b`, "u"),
];

export function placeInText(text: string): string {
  for (const [i, pattern] of PLACE_PHRASES.entries()) {
    const match = pattern.exec(text);
    if (!match) continue;
    // "Town, Region, Country" ends with a country: a town the gazetteer does
    // not know still gives its region and country.
    const last = i === PLACE_PHRASES.length - 1;
    if (last ? resolvePlace(match[0]) !== null : isPlaceOnly(match[0])) return match[0].trim();
  }
  return "";
}

function headlineFromSnippet(snippet: string): string {
  const first = snippet.replace(/^(?:About|À propos|A propos)\s+/i, "")
    .split(/(?<=[.!?])\s|\s[·|]\s|…/)[0]?.trim() ?? "";
  // A sentence cut out of a bio ("…consultant DevOps En anglais") or one
  // about the person ("Ingénieur Cloud avec 7 ans d'expérience") is not a headline.
  if (!first || first.length > 70 || /^[\p{Ll}…]/u.test(first) ||
    /^(?:i|i'm|i am|my|we|as an?|en tant que|je)\b/i.test(first) ||
    /\s(?:avec|with|depuis|since|years|ans)\s/i.test(first)) return "";
  return looksLikeJobTitle(first) ? first.replace(/[.!?]$/, "") : "";
}

const COUNTRIES =
  /\b(?:france|united kingdom|uk|germany|deutschland|spain|espa[ñn]a|italy|italia|belgium|belgique|netherlands|switzerland|suisse|portugal|ireland|luxembourg|austria|poland|sweden|denmark|norway|finland|united states|usa|canada|singapore|india|morocco|maroc|tunisia|tunisie|united arab emirates|uae)\b/i;

/** "Greater Paris Metropolitan Region", "Paris, Île-de-France, France", "Lyon Area". */
export function looksLikeLocation(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 80 || looksLikeJobTitle(t)) return false;
  if (/\bgreater\s+\S.*\b(?:area|region)\b|\bmetropolitan\b|[îi]le-de-france|\br[ée]gion(?!\p{L})/iu.test(t)) return true;
  if (/^[\p{L} .'-]+\s+area$/iu.test(t)) return true;
  // "City, Region, Country" or "City, Country" ending with a known country.
  if (/^[\p{L} .'-]+(?:,\s*[\p{L} .'-]+){1,2}$/u.test(t) && COUNTRIES.test(t.split(",").pop()!)) return true;
  // Only place names: "Lyon et périphérie", "Bruxelles", "Boulogne-Billancourt".
  return isPlaceOnly(t);
}

/** A place the result text states outright: "Location: Paris". */
function locationFromText(text: string): string {
  const stated = /\b(?:location|localisation|lieu)\s*:\s*([\p{L} '-]+(?:,\s*[\p{L} '-]+){0,2})/iu.exec(text);
  if (stated) return stated[1]!.trim().replace(/[.\s]+$/, "");
  const segment = text.split(/\s[·|]\s/).map((s) => s.trim()).find((s) => looksLikeLocation(s));
  return segment ?? "";
}

/** Job-title vocabulary (English and French) that a company name rarely contains. */
const JOB_TITLE_WORDS =
  /\b(?:engineer|developer|programmer|architect|manager|lead|head of|director|consultant|analyst|scientist|designer|devops|sre|administrator|specialist|officer|cto|ceo|cfo|coo|cio|vp|founder|co-founder|recruiter|intern|student|freelance|freelancer|expert|technician|coordinator|product owner|scrum master|tester|ing[ée]nieure?|d[ée]veloppeu(?:r|se)|chef de projet|responsable|directeur|directrice|architecte|stagiaire|alternante?|technicienne?|charg[ée]e? de)\b/i;

export function looksLikeJobTitle(text: string): boolean {
  return JOB_TITLE_WORDS.test(text);
}

const OPEN_TO_WORK_TAG = /#open ?(?:to|for) ?work\b/gi;

/** A headline segment that only says the person is looking ("Open to work",
 *  "En recherche d'emploi", "Looking for a new role"): no job title in it. */
function isAvailabilityMarker(segment: string): boolean {
  return segment.length <= 60 && !looksLikeJobTitle(segment) && detectJobSeeking(segment) !== null;
}
