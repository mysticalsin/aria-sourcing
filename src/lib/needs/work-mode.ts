// Work mode (remote, hybrid, on-site) as a brief states it, in English or
// French. "2 jours de télétravail" is hybrid, not remote; "100 % télétravail"
// is remote. Shared by the heuristic parser and the check on the model's
// reading (a work mode the text does not state is dropped).

import type { EmploymentType, LocationType } from "@/lib/types";

const FULLY_REMOTE =
  /fully remote|remote[- ]first|100\s?% remote|full[- ]remote|work from home|t[ée]l[ée]travail\s+(?:complet|total|int[ée]gral|[àa]\s+100\s?%)|100\s?%\s+(?:en\s+)?t[ée]l[ée]travail|(?:enti[èe]rement|totalement)\s+[àa]\s+distance/i;
const HYBRID =
  /\bhybrid(?:e)?\b|t[ée]l[ée]travail\s+partiel|\d\s*(?:jours?|j)\s*(?:\/\s*semaine\s*)?(?:de\s+)?t[ée]l[ée]travail|\d\s*(?:jours?|j)\s+(?:sur site|au bureau|en pr[ée]sentiel)|\d\s*days?\s+(?:remote|from home|in (?:the )?office|on[- ]site)/i;
const REMOTE = /\bremote\b|\bt[ée]l[ée]travail\b|[àa] distance/i;
const ON_SITE = /\bon-?site\b|\bin office\b|\bin-person\b|\bsur site\b|\bsur place\b|\bpr[ée]sentiel\b/i;

/** The work mode a text states, "Unspecified" when it states none. */
export function detectWorkMode(text: string): LocationType {
  if (FULLY_REMOTE.test(text)) return "Remote";
  if (HYBRID.test(text)) return "Hybrid";
  if (REMOTE.test(text)) return "Remote";
  if (ON_SITE.test(text)) return "On-site";
  return "Unspecified";
}

/** True when the text supports this work mode (a model's reading is kept). */
export function workModeStatedIn(mode: LocationType, text: string): boolean {
  if (mode === "Remote") return FULLY_REMOTE.test(text) || REMOTE.test(text);
  if (mode === "Hybrid") return HYBRID.test(text);
  if (mode === "On-site") return ON_SITE.test(text);
  return false;
}

/* ---- Target companies -------------------------------------------------------
   "Entreprises cibles : A, B", "Target companies: A, B", "idéalement issu de
   A ou B": companies whose people the recruiter wants searched. */

const TARGET_LINE = /(?:entreprises?|soci[ée]t[ée]s?|cibles?)\s+cibl[ée]e?s?\s*[:\-–]\s*([^\n]{2,200})|target compan(?:y|ies)\s*[:\-–]\s*([^\n]{2,200})|id[ée]alement (?:issu|venant)e?s? (?:de|d'|du|des) ([^\n.]{2,200})/i;

export function detectTargetCompanies(text: string): string[] {
  const match = TARGET_LINE.exec(text);
  const raw = match ? match[1] ?? match[2] ?? match[3] ?? "" : "";
  return [...new Set(raw.split(/,|;|\bou\b|\bor\b|\bet\b|\band\b|\//i)
    .map((c) => c.replace(/\([^)]*\)|["“”.]/g, " ").replace(/\s+/g, " ").trim())
    .filter((c) => c.length >= 2 && c.length <= 60))].slice(0, 6);
}

/* ---- Employment type ------------------------------------------------------
   "CDI, temps plein" is a permanent full-time job; "freelance", "portage",
   "TJM" a contract; "temps partiel" part-time. A CDD (fixed term) is a
   contract in ARIA's three types. */

const CONTRACT = /\b(?:contractor|freelance|contract role|contract position|fixed[- ]term|day rate|cdd|portage(?: salarial)?|tjm|taux journalier|mission de \d+ mois)\b/i;
const PART_TIME = /\bpart[- ]time\b|\btemps partiel\b|\bmi-temps\b/i;
const FULL_TIME = /\bfull[- ]time\b|\bpermanent\b|\bcdi\b|\btemps (?:plein|complet)\b/i;

/** The employment type a text states, "Unspecified" when none. */
export function detectEmploymentType(text: string): EmploymentType {
  if (CONTRACT.test(text)) return "Contract";
  if (PART_TIME.test(text)) return "Part-time";
  if (FULL_TIME.test(text)) return "Full-time";
  return "Unspecified";
}

/** True when the text supports this employment type (a model's reading is kept). */
export function employmentTypeStatedIn(type: EmploymentType, text: string): boolean {
  if (type === "Contract") return CONTRACT.test(text) || /\bcontract\b/i.test(text);
  if (type === "Part-time") return PART_TIME.test(text);
  if (type === "Full-time") return FULL_TIME.test(text);
  return false;
}
