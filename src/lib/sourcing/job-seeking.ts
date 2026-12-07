// Is this person looking for a job? Read from the public text of a profile
// (LinkedIn headline, search snippet, GitHub bio), never guessed.
//
// Two levels:
// - "seeking": the text says the person is actively looking ("#OpenToWork",
//   "En recherche d'emploi", "Looking for a new role", "Disponible
//   immédiatement").
// - "open": the text says the person listens to offers ("Open to new
//   opportunities", "À l'écoute du marché").
// Nothing found means "not stated", not "employed": most people never say.
//
// A negation just before the phrase ("not open to work", "pas en recherche")
// cancels it. A recruiter's or a hiring manager's text ("we are hiring",
// "recherche un développeur") is not a job search: in that context only the
// unambiguous markers count.

import { roleToVerify } from "./role-check";
import type { Candidate, JobSeekingSignal, JobSeekingStatus } from "@/lib/types";

interface Pattern {
  re: RegExp;
  status: JobSeekingStatus;
  /** Still counts in a hiring/recruiter context. */
  strong?: boolean;
}

// Matched against fold(): lower case, accents removed, curly quotes as '.
const PATTERNS: Pattern[] = [
  // English
  { re: /#?\bopen ?(?:to|for) ?work\b/, status: "seeking", strong: true },
  { re: /\bjob ?seeker\b|\bjob ?seeking\b|\bcurrently unemployed\b|\bbetween jobs\b/, status: "seeking", strong: true },
  { re: /\bactively (?:looking|seeking|searching)\b/, status: "seeking" },
  { re: /\b(?:looking|searching) for (?:a |an |my |the )?(?:new |next )?(?:job|role|position|opportunit\w*|employment|challenge|permanent role|full[- ]time role)\b/, status: "seeking" },
  { re: /\bseeking (?:a |an |my )?(?:new |next )?(?:job|role|position|opportunit\w*|employment|challenge)\b/, status: "seeking" },
  { re: /\b(?:immediately available|available (?:immediately|now|for (?:hire|work|a new (?:job|role|position)|new (?:opportunit\w*|roles?|positions?))))\b/, status: "seeking" },
  { re: /\bopen to (?:new |exciting |the next )?(?:opportunit\w*|challenges?|offers?|roles?|positions?)\b/, status: "open" },
  { re: /\bopen for (?:new )?(?:opportunit\w*|challenges?)\b/, status: "open" },
  // French
  { re: /\bdemandeu(?:r|se) d'emploi\b|\ben transition professionnelle\b/, status: "seeking", strong: true },
  { re: /\ben (?:recherche|quete)(?: active)? (?:d'|de |du )[^.|·•\n]{0,40}?\b(?:emploi|poste|cdi|cdd|opportunit\w*|missions?|defis?|challenges?|aventure|job|contrat)\b/, status: "seeking", strong: true },
  { re: /\ben recherche active\b/, status: "seeking", strong: true },
  // A headline segment that is only "En recherche".
  { re: /(?:^|[|·•\-–—,]\s*)en recherche\s*(?:$|[|·•\-–—,.!])/, status: "seeking", strong: true },
  { re: /\ba la recherche (?:d'|de |du )[^.|·•\n]{0,30}?\b(?:emploi|poste|cdi|cdd|opportunit\w*|job|missions?|defis?|challenges?|aventure)\b/, status: "seeking" },
  { re: /\b(?:je )?recherche (?:un |une |mon |ma )?(?:nouveau |nouvelle |prochain |prochaine )?(?:poste|emploi|cdi|cdd|opportunit\w*|job)\b/, status: "seeking" },
  { re: /\bdisponible (?:immediatement|de suite|des maintenant|des a present|rapidement|pour (?:un )?(?:nouveau|nouvelle|cdi|poste|emploi))\b/, status: "seeking" },
  { re: /\ba l'ecoute (?:du marche|des opportunit\w*|d'opportunit\w*|de (?:nouvelles )?opportunit\w*|de nouveaux (?:defis|challenges)|de propositions)\b/, status: "open" },
  { re: /\bouvert(?:e)? (?:a|aux) (?:de |des |toute |toutes )?(?:nouvelles? )?(?:opportunit\w*|propositions|challenges|defis)\b/, status: "open" },
  // Spanish, Portuguese, German
  { re: /\ben busqueda (?:activa )?de (?:empleo|trabajo)\b|\bbuscando (?:empleo|trabajo|nuevas oportunidades)\b/, status: "seeking" },
  { re: /\bem busca de (?:emprego|recolocacao|novas oportunidades)\b/, status: "seeking" },
  { re: /\bauf (?:der )?(?:jobsuche|stellensuche)\b|\bsuche (?:eine )?neue (?:herausforderung|stelle)\b/, status: "seeking" },
  { re: /\babiert[oa] a (?:nuevas )?oportunidades\b|\babert[oa] a (?:novas )?oportunidades\b|\boffen fur neue (?:herausforderungen|moglichkeiten)\b/, status: "open" },
];

const NEGATION_BEFORE = /\b(?:not|n't|no longer|never|pas|plus|non|nicht|no)\s+(?:currently\s+|actuellement\s+|vraiment\s+)?$/;

const HIRING_CONTEXT =
  /#hiring|\bwe(?:'re| are) (?:hiring|recruiting|looking for)\b|\bi(?:'m| am) (?:hiring|recruiting)\b|\bnous recrutons\b|\bon recrute\b|\bje recrute\b|\brecrut(?:eur|euse|ement)\b|\brecruit(?:er|ing|ment)\b|\btalent acquisition\b|\bheadhunter\b|\bchasseu(?:r|se) de tetes\b|\b(?:recherche|looking for|cherche) (?:un |une |des |a |an )?(?:candidat|candidate|talent|profil|profile|developpeu|developer|ingenieu|engineer|consultant)/;

/** Lower case, accents removed, same length as the input (UTF-16 units), so
 *  a match position points back into the original text. */
function fold(text: string): string {
  let out = "";
  for (const ch of text) {
    if (ch === "\u2019" || ch === "\u2018" || ch === "`") { out += "'"; continue; }
    const folded = ch.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    const lower = ch.toLowerCase();
    out += folded.length === ch.length ? folded : lower.length === ch.length ? lower : ch;
  }
  return out;
}

/** The headline segment or sentence that holds the match, for the recruiter. */
function evidenceAround(text: string, start: number, end: number): string {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const left = Math.max(...[/[|·•\n]/g, /\.\s/g, /\s[-–—]\s/g].map((re) => {
    let last = -1;
    for (const m of before.matchAll(re)) last = (m.index ?? -1) + m[0].length;
    return last;
  }), 0);
  const rightOffsets = [/[|·•\n]/, /\.\s/, /\s[-–—]\s/].map((re) => {
    const m = re.exec(after);
    return m ? m.index : after.length;
  });
  const right = end + Math.min(...rightOffsets);
  const segment = text.slice(left, right).replace(/\s+/g, " ").trim();
  return segment.length > 140 ? `${segment.slice(0, 137).trimEnd()}…` : segment;
}

/** The strongest job-search signal the text states, or null. */
export function detectJobSeeking(text: string): JobSeekingSignal | null {
  if (!text || !text.trim()) return null;
  const original = text.slice(0, 4000);
  const folded = fold(original);
  const hiring = HIRING_CONTEXT.test(folded);
  let best: { status: JobSeekingStatus; start: number; end: number } | null = null;
  for (const pattern of PATTERNS) {
    if (hiring && !pattern.strong) continue;
    if (best?.status === "seeking" && pattern.status === "open") continue;
    const re = new RegExp(pattern.re.source, "g");
    for (const m of folded.matchAll(re)) {
      const start = m.index ?? 0;
      if (NEGATION_BEFORE.test(folded.slice(Math.max(0, start - 30), start))) continue;
      if (!best || (best.status === "open" && pattern.status === "seeking")) {
        best = { status: pattern.status, start, end: start + m[0].length };
      }
      break;
    }
  }
  if (!best) return null;
  return { status: best.status, evidence: evidenceAround(original, best.start, best.end) };
}

/** 2 actively looking, 1 open to offers, 0 not stated. */
export function availabilityRank(candidate: Pick<Candidate, "jobSeeking">): number {
  const status = candidate.jobSeeking?.status;
  return status === "seeking" ? 2 : status === "open" ? 1 : 0;
}

/** Who to look at and contact first: people looking for a job, then people
 *  open to offers, then everyone else; best match first within each group. */
export function compareForOutreach(
  a: Pick<Candidate, "jobSeeking" | "matchScore"> & { recentActivity?: string },
  b: Pick<Candidate, "jobSeeking" | "matchScore"> & { recentActivity?: string },
): number {
  // A profile whose role is still to verify comes after the confirmed ones.
  const toVerify = (c: { recentActivity?: string }) => Number(roleToVerify({ recentActivity: c.recentActivity ?? "" }));
  return toVerify(a) - toVerify(b) || availabilityRank(b) - availabilityRank(a) || b.matchScore - a.matchScore;
}

/** The `jobSeeking` field for a candidate built from this text (spread it). */
export function jobSeekingField(text: string): Pick<Candidate, "jobSeeking"> {
  const signal = detectJobSeeking(text);
  return signal ? { jobSeeking: signal } : {};
}

export const JOB_SEEKING_LABEL: Record<JobSeekingStatus, string> = {
  seeking: "Open to work",
  open: "Open to offers",
};
