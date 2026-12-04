// What ARIA notices in a brief that the person may not have anticipated:
// a contradiction, a missing fact that changes who to search, a market or
// location consequence. Each insight is a question, a risk or a suggestion;
// a suggestion may carry a one-click change, which the person applies or
// ignores. Nothing here changes the brief by itself.
//
// Two sources: these rules (deterministic, free, always on) and the brief
// reader model (src/lib/ai/intake.ts), whose insights must quote the brief.

import type { JobAnalysis } from "@/lib/types";
import { geoTargetForJob } from "@/lib/geo/target";
import { resolvePlace } from "@/lib/geo/places";

export type BriefInsightKind = "question" | "risk" | "suggestion";

export type BriefInsightPatch = Partial<Pick<JobAnalysis,
  "titleVariants" | "searchRadiusKm" | "requiredSkills" | "niceToHaveSkills" | "seniority">>;

export interface BriefInsight {
  /** Stable for a given brief state, so a dismissal sticks. */
  id: string;
  kind: BriefInsightKind;
  message: string;
  source: "rules" | "ai";
  /** The brief's own words the insight relies on (AI insights). */
  quote?: string;
  /** A change the person can apply with one click. */
  patch?: BriefInsightPatch;
  applyLabel?: string;
}

/** An insight the brief reader returned (already checked against the text). */
export interface AiBriefInsight {
  kind: BriefInsightKind;
  message: string;
  quote: string;
}

const FRANCOPHONE = new Set(["FR", "BE", "CH", "LU", "MC", "MA", "TN", "DZ", "SN", "CI", "CM", "MU", "MG"]);

/* ---- Title variants (English <-> French) --------------------------------- */

const SENIORITY_WORDS = /\b(?:senior|junior|sr\.?|jr\.?|confirm[ée]e?|exp[ée]riment[ée]e?|d[ée]butant|lead)\b|\((?:[hfmwx]\s*\/\s*[hfmwx](?:\s*\/\s*[hfmwx])?)\)|\b[hf]\s*\/\s*[hf]\b/gi;

const EN_TO_FR_WORD: Record<string, string> = {
  data: "Data", "big data": "Big Data", software: "logiciel", network: "réseau", security: "sécurité",
  cybersecurity: "cybersécurité", system: "système", systems: "systèmes", test: "test", qa: "qualité logicielle",
  cloud: "Cloud", devops: "DevOps", "embedded software": "logiciel embarqué", embedded: "embarqué",
  mechanical: "mécanique", electrical: "électrique", electronics: "électronique", quality: "qualité",
  process: "procédés", production: "production", maintenance: "maintenance", validation: "validation",
  "machine learning": "Machine Learning", ml: "Machine Learning", ai: "IA", sap: "SAP", salesforce: "Salesforce",
  java: "Java", python: "Python", ".net": ".NET", php: "PHP", react: "React", angular: "Angular", mobile: "mobile",
  fullstack: "Full Stack", "full stack": "Full Stack", "back end": "Back-end", "back-end": "Back-end", backend: "Back-end",
  "front end": "Front-end", "front-end": "Front-end", frontend: "Front-end", web: "web", infrastructure: "infrastructure",
  bi: "BI", business: "métier", functional: "fonctionnel", solution: "solution", solutions: "solutions",
  application: "applicatif", applications: "applicatif", it: "informatique", integration: "intégration",
};

const FR_TO_EN_WORD: Record<string, string> = Object.fromEntries(
  // A term written the same in both languages ("DevOps", "Cloud", "SAP")
  // keeps its spelling; a French word takes the English one.
  Object.entries(EN_TO_FR_WORD).map(([en, fr]) => [fr.toLowerCase(), /^[A-Z.]/.test(fr) ? fr : en.replace(/\b\w/g, (m) => m.toUpperCase())]),
);
Object.assign(FR_TO_EN_WORD, { "données": "Data", "logiciel": "Software", "réseaux": "Network", "systèmes": "Systems", "études": "Software" });

function frWord(en: string): string | null {
  return EN_TO_FR_WORD[en.toLowerCase()] ?? null;
}
function enWord(fr: string): string | null {
  return FR_TO_EN_WORD[fr.toLowerCase()] ?? null;
}

/** French titles for an English one and English titles for a French one
 *  ("Data Engineer" -> "Ingénieur Data"; "Développeur Java" -> "Java
 *  Developer"). Only common patterns; nothing when unsure. */
export function titleTranslations(title: string): string[] {
  const clean = title.replace(SENIORITY_WORDS, " ").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const out: string[] = [];
  const en = /^(.+?)\s+(engineer|developer|analyst|architect|consultant|administrator|tester)$/i.exec(clean);
  if (en) {
    const [, rawX, role] = en;
    const x = rawX!.trim();
    const fx = frWord(x) ?? (/^[A-Z0-9.#+-]+$/.test(x) || /^[A-Z][a-z]+$/.test(x) ? x : null);
    const r = role!.toLowerCase();
    if (fx) {
      if (r === "engineer") out.push(`Ingénieur ${fx}`, ...(x.toLowerCase() === "software" ? ["Développeur"] : []));
      if (r === "developer") out.push(`Développeur ${fx}`);
      if (r === "analyst") out.push(`Analyste ${fx}`);
      if (r === "architect") out.push(`Architecte ${fx}`);
      if (r === "consultant") out.push(`Consultant ${fx}`);
      if (r === "administrator") out.push(`Administrateur ${fx}`);
      if (r === "tester") out.push(`Testeur ${fx}`);
    }
    if (r === "developer" && /^(full ?stack|back-?end|front-?end)$/i.test(x)) out.push(`${x} Engineer`);
  }
  const pm = /^(project|product)\s+manager$/i.exec(clean);
  if (pm) out.push(pm[1]!.toLowerCase() === "project" ? "Chef de projet" : "Chef de produit");
  const fr = /^(ing[ée]nieur(?:e)?|d[ée]veloppeu(?:r|se)|analyste|architecte|administrat(?:eur|rice)|testeu(?:r|se))\s+(.+)$/i.exec(clean);
  if (fr) {
    const [, role, rawX] = fr;
    const x = rawX!.replace(/^(?:en|de|des|du)\s+/i, "").trim();
    const ex = enWord(x) ?? (/^[A-Z0-9.#+-]+$/.test(x) || /^[A-Z][a-z]+$/.test(x) ? x : null);
    const r = role!.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
    if (ex) {
      if (r.startsWith("ingenieur")) out.push(`${ex} Engineer`);
      if (r.startsWith("developpeu")) out.push(`${ex} Developer`);
      if (r === "analyste") out.push(`${ex} Analyst`);
      if (r === "architecte") out.push(`${ex} Architect`);
      if (r.startsWith("administrat")) out.push(`${ex} Administrator`);
      if (r.startsWith("testeu")) out.push(`${ex} Tester`);
    }
  }
  if (/^chef de projet$/i.test(clean)) out.push("Project Manager");
  if (/^chef de produit$/i.test(clean)) out.push("Product Manager");
  const same = clean.toLowerCase();
  return [...new Set(out.map((t) => t.replace(/\s+/g, " ").trim()))].filter((t) => t.toLowerCase() !== same).slice(0, 3);
}

/* ---- Rules ------------------------------------------------------------------ */

function daysUntil(iso: string | null | undefined, now: Date): number | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? Math.round((at - now.getTime()) / 86_400_000) : null;
}

function key(...parts: (string | number | null | undefined)[]): string {
  return parts.map((p) => String(p ?? "")).join(":").toLowerCase().replace(/\s+/g, " ").slice(0, 160);
}

/**
 * Insights for a brief. `ai` adds the reader model's own insights and title
 * suggestions; `now` is for the start-date check.
 */
export function briefInsights(
  job: JobAnalysis,
  options: { ai?: AiBriefInsight[]; suggestedTitleVariants?: string[]; now?: Date } = {},
): BriefInsight[] {
  const now = options.now ?? new Date();
  const out: BriefInsight[] = [];
  const target = geoTargetForJob(job);
  const location = (job.location ?? "").trim();
  const remote = job.locationType === "Remote";

  // Where: the first thing sourcing needs.
  if (!target) {
    if (location) {
      out.push({ id: key("place-unknown", location), kind: "question", source: "rules",
        message: `ARIA does not recognise "${location}" as a place. Write a city, a region or a country, or LinkedIn results can come from any country.` });
    } else if (remote) {
      out.push({ id: key("remote-where"), kind: "question", source: "rules",
        message: "Remote from which countries? Payroll, time zone and language usually limit it; without a country, profiles come from anywhere." });
    } else {
      out.push({ id: key("place-missing"), kind: "question", source: "rules",
        message: "Where will the person work? The brief names no city, so sourcing cannot keep to an area." });
    }
  }

  // Seniority and years of experience that disagree.
  const min = job.minYearsExperience;
  const max = job.maxYearsExperience;
  if (job.seniority === "Junior" && min !== null && min >= 4) {
    out.push({ id: key("junior-years", min), kind: "risk", source: "rules",
      message: `"Junior" with at least ${min} years of experience: which one should ARIA search for? The two give different people.` });
  }
  if (["Senior", "Staff", "Principal", "Lead", "Director"].includes(job.seniority) && max !== null && max <= 2) {
    out.push({ id: key("senior-years", max), kind: "risk", source: "rules",
      message: `"${job.seniority}" with at most ${max} years of experience: confirm the level with the hiring manager.` });
  }
  if (min !== null && max !== null && min > max) {
    out.push({ id: key("years-inverted", min, max), kind: "risk", source: "rules",
      message: `The experience range reads ${min} to ${max} years: the minimum is above the maximum.` });
  }
  if (job.salaryMin !== null && job.salaryMax !== null && job.salaryMin > job.salaryMax) {
    out.push({ id: key("salary-inverted"), kind: "risk", source: "rules",
      message: "The salary range has its minimum above its maximum." });
  }

  // A seniority word in the title that the level does not reflect.
  const titleLevel = /\b(senior|sr\.?|confirm[ée]e?|exp[ée]riment[ée]e?)\b/i.test(job.title) ? "Senior"
    : /\b(junior|jr\.?|d[ée]butant)\b/i.test(job.title) ? "Junior"
      : /\blead\b/i.test(job.title) ? "Lead" : null;
  if (titleLevel && job.seniority === "Unspecified") {
    out.push({ id: key("title-level", titleLevel), kind: "suggestion", source: "rules",
      message: `The title says "${titleLevel}" but the level is not set; scoring cannot use it.`,
      patch: { seniority: titleLevel as JobAnalysis["seniority"] }, applyLabel: `Set level to ${titleLevel}` });
  }

  // Skills: too many required narrows the search to nobody; too few, to everybody.
  const required = job.requiredSkills.filter((s) => s.trim());
  if (required.length > 7) {
    const keep = required.slice(0, 5);
    const move = required.slice(5);
    out.push({ id: key("too-many-required", required.length), kind: "suggestion", source: "rules",
      message: `${required.length} required skills: few public profiles show that many, so good people get scored down. Keep the first 5 as required and move ${move.length} to nice-to-have?`,
      patch: { requiredSkills: keep, niceToHaveSkills: [...new Set([...move, ...job.niceToHaveSkills])] },
      applyLabel: `Move ${move.length} to nice-to-have` });
  } else if (required.length === 1) {
    out.push({ id: key("one-required", required[0]), kind: "question", source: "rules",
      message: `Only one required skill (${required[0]}): sourcing will be broad. Which two or three skills are must-haves for this role?` });
  }

  // Other titles for the same job: LinkedIn members write their headline in
  // their own language, so an English-only search misses French profiles.
  const country = target?.places[0]?.place.country ?? target?.countries[0] ??
    (location ? resolvePlace(location)?.country : undefined);
  const known = new Set([job.title, ...(job.titleVariants ?? [])].map((t) => t.toLowerCase().trim()));
  const offered = [...new Set([...(options.suggestedTitleVariants ?? []), ...titleTranslations(job.title)]
    .map((t) => t.replace(/\s+/g, " ").trim())
    .filter((t) => t && t.length <= 80 && !known.has(t.toLowerCase())))].slice(0, 4);
  const francophone = (country && FRANCOPHONE.has(country)) || job.language === "fr";
  if (offered.length > 0 && (francophone || (options.suggestedTitleVariants?.length ?? 0) > 0)) {
    out.push({ id: key("title-variants", ...offered), kind: "suggestion", source: options.suggestedTitleVariants?.length ? "ai" : "rules",
      message: `People doing this job also call it ${offered.map((t) => `"${t}"`).join(", ")}. Search these titles too?`,
      patch: { titleVariants: [...(job.titleVariants ?? []), ...offered].slice(0, 6) },
      applyLabel: "Search these titles too" });
  }

  // A start date closer than the usual notice period.
  const days = daysUntil(job.expectedStartDate, now);
  const soon = days !== null ? days >= 0 && days < 45 : ["ASAP", "Critical"].includes(job.urgency);
  if (soon && job.employmentType !== "Contract") {
    const when = days !== null ? `A start in ${days} days` : "An immediate start";
    out.push({ id: key("notice", days ?? job.urgency), kind: "risk", source: "rules",
      message: `${when}: an employed person usually gives 1 to 3 months' notice (3 for French "cadres"). It mostly reaches people available now; ARIA already puts those first. A freelance or a later start widens the pool.` });
  }

  for (const insight of options.ai ?? []) {
    const message = insight.message.trim();
    if (!message) continue;
    out.push({ id: key("ai", message), kind: insight.kind, source: "ai", message, ...(insight.quote.trim() ? { quote: insight.quote.trim() } : {}) });
  }
  return out;
}

/** Apply an insight's change to a brief (the person clicked its button). */
export function applyInsight(job: JobAnalysis, insight: BriefInsight): JobAnalysis {
  return insight.patch ? { ...job, ...insight.patch } : job;
}
