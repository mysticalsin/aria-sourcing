// Work history read back from a public profile's search-result text.
//
// LinkedIn's public page lists each job with its dates, its length and its
// place: "Sopra Steria Graphic Ingénieur DevOps Sopra Steria Feb 2020 -
// Present 4 years 11 months Lyon" (the logo's alt text, the title, the
// company, the dates), or on the French page "Ingénieur DevOps Mantu janv.
// 2016 - aujourd’hui · 8 ans 11 mois". The text Claude cites from a result
// keeps those lines. This module reads them: which job, when, for how long,
// where. A job is an entry only when the text shows its dates; nothing is
// inferred, and the history is only the part the result showed (so a total
// is a lower bound).
//
// It also reads what people write about their own experience: "plus de
// 10 ans en tant qu'ingénieur DevOps", "8 years as a Data Engineer".
//
// Every pattern here is linear: alternations of fixed words, no repetition
// of a group that can match the same text two ways (shift 475: one such
// regex froze a live run).

import { isPlaceOnly } from "@/lib/geo/places";
import { clip } from "@/lib/utils";

export interface ExperienceEntry {
  /** The job title as shown. When the text does not separate it from the
   *  employer, the employer's name is still in it. */
  title: string;
  company?: string;
  /** As written: "Feb 2020", "janv. 2016", "2016". */
  from: string;
  /** As written; "Present" for a job the person still has. */
  to: string;
  current: boolean;
  /** The length the page shows, else the length the dates give. */
  months: number | null;
  /** First and last month of the job (year * 12 + month - 1), unknown
   *  months taken at their shortest. */
  startIndex: number;
  endIndex: number;
  place?: string;
}

/** A sentence in which the person states years in a job, with the words
 *  that follow the number (checked against the role by the caller). */
export interface YearsClaim {
  years: number;
  about: string;
  /** The words say "of experience" (professional experience in general). */
  experience: boolean;
  quote: string;
}

const MONTH_WORD =
  "(?:jan(?:uary|vier|v)?|feb(?:ruary)?|f[ée]v(?:rier|r)?|mar(?:ch|s)?|apr(?:il)?|avr(?:il)?|may|mai|june?|juin|july?|juil(?:let)?|aug(?:ust)?|ao[uû]t|sep(?:tember|tembre|t)?|oct(?:ober|obre)?|nov(?:ember|embre)?|d[ée]c(?:ember|embre)?)\\.?";
const DATE = `(?:(${MONTH_WORD})\\s+)?((?:19|20)\\d{2})`;
const NOW_WORD = "(present|now|today|current|aujourd['’]hui|actuel(?:lement)?|en cours)";
// Groups: 1-2 start month and year, 3-4 end month and year, 5 "Present".
const RANGE = new RegExp(`(?<![\\p{L}\\d])${DATE}\\s*[-–—]\\s*(?:${DATE}|${NOW_WORD})(?![\\p{L}\\d])`, "giu");
/** The length LinkedIn writes after the dates: "4 years 11 months",
 *  "· 8 ans 11 mois", "1 yr 2 mos", "less than a year". */
const DURATION = /\s*(?:[·•|,]\s*)?(?:(less than a year|moins d['’]un an)|(?:(\d{1,2})\s*(?:years?|yrs?|ans?)(?![\p{L}]))?\s*(?:(\d{1,2})\s*(?:months?|mos?|mois)(?![\p{L}]))?)/iuy;
/** The same, anywhere in a head ("Mantu 8 years 3 months Ingénieur DevOps":
 *  several jobs at one employer share a header with the total length). */
const DURATION_ANYWHERE = /(?<![\p{L}\d])\d{1,2}\s*(?:years?|yrs?|ans?|months?|mos?|mois)(?![\p{L}])(?:\s*\d{1,2}\s*(?:months?|mos?|mois)(?![\p{L}]))?/giu;
/** Section headings of a public profile; only "Experience" lists jobs.
 *  Case-sensitive: headings are capitalised, "en cours" is not "Cours". */
const SECTION = /(?<![\p{L}])(Volunteer Experience|Experience|Expérience|Experiences|Expériences|Education|Formation|Licenses & Certifications|Licences et certifications|Certifications|Bénévolat|Projects|Projets|Courses|Honors & Awards|Publications|Languages|Langues|Recommendations|Recommandations)(?![\p{L}])/gu;
const JOB_SECTIONS = new Set(["Experience", "Expérience", "Experiences", "Expériences"]);
/** A degree or a school, never a job: a title that starts with a degree
 *  ("Master Informatique", "Mastère DevOps") or names a school. "Scrum
 *  Master" is a job (live run, shift 477). */
const DEGREE = /^(?:master|mast[èe]re|licence|bachelor|dipl[ôo]m\p{L}*|bts|dut|msc|mba|phd|doctorat|baccalaur[ée]at)(?![\p{L}])|(?<![\p{L}])(?:degree|[ée]cole|school|universit\p{L}*|lyc[ée]e|bootcamp)(?![\p{L}])/iu;

/** A degree or a school ("Master, Informatique", "Université Lyon 1"). */
export function isDegreeOrSchool(text: string): boolean {
  return DEGREE.test(text.trim());
}

function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** 1-12 from "Feb", "févr.", "juil", "June"; null when absent. */
function monthNumber(word: string | undefined): number | null {
  if (!word) return null;
  const w = fold(word).replace(/\./g, "");
  if (w.startsWith("ju")) return w.startsWith("jul") || w.startsWith("juil") ? 7 : 6;
  const order = ["jan", "feb|fev", "mar", "apr|avr", "may|mai", "", "", "aug|aou", "sep", "oct", "nov", "dec"];
  const prefix = w.slice(0, 3);
  const index = order.findIndex((alts) => alts && alts.split("|").includes(prefix));
  return index >= 0 ? index + 1 : null;
}

const words = (text: string) => text.trim().split(/\s+/).filter(Boolean);

/** The job title (and employer when the text separates them) before a date range. */
function readHead(rawHead: string): { title: string; company?: string } {
  // The part after the last separator: a previous job's description, a
  // heading or another quote ends there.
  const cut = Math.max(
    ...[" · ", " | ", " • ", ". ", "! ", "? ", "… ", "...", ": "].map((sep) => {
      const at = rawHead.lastIndexOf(sep);
      return at < 0 ? -1 : at + sep.length;
    }),
  );
  let head = (cut > 0 ? rawHead.slice(cut) : rawHead).replace(/^\s*(?:Experience|Expérience)s?\s*[-–:]?\s*/u, "").trim();
  let company: string | undefined;
  const graphic = head.lastIndexOf(" Graphic ");
  if (graphic >= 0 || head.startsWith("Graphic ")) {
    const before = words(graphic >= 0 ? head.slice(0, graphic) : "");
    let rest = (graphic >= 0 ? head.slice(graphic + " Graphic ".length) : head.slice("Graphic ".length)).trim();
    // Several jobs at one employer: "Mantu 8 years 3 months Ingénieur DevOps".
    let last: RegExpExecArray | null = null;
    DURATION_ANYWHERE.lastIndex = 0;
    for (let m = DURATION_ANYWHERE.exec(rest); m; m = DURATION_ANYWHERE.exec(rest)) last = m;
    if (last) rest = rest.slice(last.index + last[0].length).trim();
    // The employer is written before "Graphic" and again after the title.
    const restWords = words(rest);
    for (let n = Math.min(6, before.length, restWords.length - 1); n >= 1; n--) {
      const name = before.slice(-n).join(" ");
      if (restWords.slice(-n).join(" ") === name) {
        company = name;
        rest = restWords.slice(0, -n).join(" ");
        break;
      }
    }
    if (!company && last && before.length) company = before.slice(-Math.min(4, before.length)).join(" ");
    head = rest;
  } else {
    head = words(head).slice(-8).join(" ");
  }
  return { title: clip(head.replace(/^[\s,;–-]+|[\s,;–-]+$/g, ""), 120), ...(company ? { company: clip(company, 80) } : {}) };
}

/** The place written right after a job's length ("Lyon, Auvergne-Rhône-Alpes,
 *  France"), and where it ends; null when the next words are not a place. */
function readPlace(text: string, at: number): { place: string; end: number } | null {
  // "· Lyon, Auvergne-Rhône-Alpes, France": the separator before the place
  // is skipped (lines joined with " · ", the extension's page text).
  const lead = /^\s*[·•|]?\s*/.exec(text.slice(at, at + 4))?.[0].length ?? 0;
  at += lead;
  const window = text.slice(at, at + 120);
  const stop = window.search(/\s[·|•]\s|\.\s/);
  const scope = stop >= 0 ? window.slice(0, stop) : window;
  const tokens: { word: string; end: number }[] = [];
  const token = /\S+/g;
  for (let m = token.exec(scope); m && tokens.length < 6; m = token.exec(scope)) tokens.push({ word: m[0], end: m.index + m[0].length });
  for (let n = tokens.length; n >= 1; n--) {
    const phrase = tokens.slice(0, n).map((t) => t.word).join(" ").replace(/[,;]+$/, "");
    // "Orange Graphic ..." starts the next job (the employer's logo), not a place.
    if (tokens[n]?.word === "Graphic") continue;
    if (/\p{Lu}/u.test(phrase[0] ?? "") && isPlaceOnly(phrase)) return { place: phrase, end: at + tokens[n - 1]!.end };
  }
  return null;
}

/** A job's dates as the page writes them, with its length. */
export type JobDates = Pick<ExperienceEntry, "from" | "to" | "current" | "months" | "startIndex" | "endIndex">;

/** The dates of one RANGE match, the length written after them, and where
 *  that length ends; null for dates that cannot be a job (future, reversed,
 *  over 50 years). */
function datesAt(text: string, m: RegExpExecArray, now: Date): (JobDates & { end: number }) | null {
  const [whole, fromMonth, fromYear, toMonth, toYear, present] = m;
  let end = m.index + whole.length;
  DURATION.lastIndex = end;
  const duration = DURATION.exec(text);
  let shownMonths: number | null = null;
  if (duration && duration[0].trim()) {
    if (!duration[1] && (duration[2] || duration[3])) shownMonths = Number(duration[2] ?? 0) * 12 + Number(duration[3] ?? 0);
    end += duration[0].length;
  }
  const nowIndex = now.getUTCFullYear() * 12 + now.getUTCMonth();
  const startIndex = Number(fromYear) * 12 + (monthNumber(fromMonth) ?? 12) - 1;
  const current = Boolean(present);
  // "Present" is when the page was read, by a search engine often months
  // ago: the length the page shows then is the safe one.
  const endIndex = current
    ? (shownMonths ? Math.min(nowIndex, startIndex + shownMonths - 1) : nowIndex)
    : Number(toYear) * 12 + (monthNumber(toMonth) ?? 1) - 1;
  if (endIndex < startIndex || endIndex > nowIndex + 1 || endIndex - startIndex > 50 * 12) return null;
  return {
    from: `${fromMonth ? `${fromMonth} ` : ""}${fromYear}`,
    to: current ? "Present" : `${toMonth ? `${toMonth} ` : ""}${toYear}`,
    current,
    months: shownMonths ?? endIndex - startIndex + 1,
    startIndex,
    endIndex,
    end,
  };
}

/** The first job dates written in a line ("Jan 2020 - Present · 4 yrs 11
 *  mos"), or null. */
export function readDates(line: string, now: Date = new Date()): JobDates | null {
  RANGE.lastIndex = 0;
  for (let m = RANGE.exec(line); m; m = RANGE.exec(line)) {
    const dates = datesAt(line, m, now);
    if (dates) {
      const { end: _end, ...rest } = dates;
      return rest;
    }
  }
  return null;
}

/**
 * The jobs a result's text shows with their dates, in the order written
 * (LinkedIn: newest first). Degrees and the education section are left
 * out. `now` dates "Present".
 */
export function readExperience(text: string, now: Date = new Date()): ExperienceEntry[] {
  const entries: ExperienceEntry[] = [];
  const sections: { at: number; jobs: boolean }[] = [];
  SECTION.lastIndex = 0;
  for (let m = SECTION.exec(text); m; m = SECTION.exec(text)) sections.push({ at: m.index, jobs: JOB_SECTIONS.has(m[1]!) });
  let previousEnd = 0;
  RANGE.lastIndex = 0;
  for (let m = RANGE.exec(text); m; m = RANGE.exec(text)) {
    const dates = datesAt(text, m, now);
    const end = dates ? dates.end : m.index + m[0].length;
    const place = readPlace(text, end);
    const head = readHead(text.slice(previousEnd, m.index));
    previousEnd = place ? place.end : end;
    const section = sections.filter((s) => s.at < m!.index).pop();
    if (section && !section.jobs) continue;
    if (!dates || !head.title || DEGREE.test(head.title)) continue;
    const { end: _end, ...jobDates } = dates;
    entries.push({
      title: head.title,
      ...(head.company ? { company: head.company } : {}),
      ...jobDates,
      ...(place ? { place: clip(place.place, 80) } : {}),
    });
  }
  return entries;
}

const CLAIM = /(?<![\p{L}\d])(\d{1,2})\s*\+?\s*(?:ans|years?|yrs)(?![\p{L}])/giu;
const HIRING = /\b(?:recherch|recrut|cherchons|hiring|we are looking|we're looking|looking for an?|seeking an?|join our|rejoindre|offre|job offer|vacancy|poste a pourvoir)/;
/** "d'expérience", "of experience", "of professional experience". */
const OF_EXPERIENCE = /^(?:d['’]\s*exp[ée]rience|de exp[ée]rience|(?:of\s+)?(?:professional\s+|relevant\s+|hands-on\s+)?experience|exp[ée]rience)(?![\p{L}])/iu;

/** "10 ans en tant qu'ingénieur DevOps", "8+ years as a Data Engineer",
 *  "15 ans d'expérience": the number and the words after it, up to the next
 *  number or the end of the sentence. `experience`: the words say it is
 *  professional experience ("d'expérience"); otherwise the caller checks
 *  that they name the role. */
export function readYearsClaims(text: string): YearsClaim[] {
  const claims: YearsClaim[] = [];
  CLAIM.lastIndex = 0;
  for (let m = CLAIM.exec(text); m; m = CLAIM.exec(text)) {
    const years = Number(m[1]);
    const before = fold(text.slice(Math.max(0, m.index - 8), m.index));
    if (years < 1 || years > 45 || /il y a\s*$/.test(before)) continue;
    // A job ad the person posted ("Nous recrutons un DevOps avec 5 ans
    // d'expérience") is not their own experience.
    const sentence = text.slice(Math.max(0, m.index - 100), m.index).split(/[.!?…](?:\s|$)/).pop() ?? "";
    if (HIRING.test(fold(sentence))) continue;
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 80);
    const about = after.split(/\d|[.!?;](?:\s|$)|…/)[0]!.trim();
    if (!about || /^(?:ago|old|later|plus tard)(?![\p{L}])/iu.test(about)) continue;
    claims.push({ years, about: clip(about, 80), experience: OF_EXPERIENCE.test(about), quote: clip(`${m[0]} ${about}`.replace(/\s+/g, " "), 120) });
  }
  return claims.slice(0, 6);
}

/** "Ingénieur DevOps · Sopra Steria · Feb 2020 – Present (4 yrs 11 mos) · Lyon". */
export function experienceLine(entry: ExperienceEntry): string {
  const years = entry.months != null ? Math.floor(entry.months / 12) : 0;
  const rest = entry.months != null ? entry.months % 12 : 0;
  const length = entry.months == null ? "" : ` (${[years ? `${years} yr${years > 1 ? "s" : ""}` : "", rest ? `${rest} mo${rest > 1 ? "s" : ""}` : ""].filter(Boolean).join(" ") || "under a month"})`;
  return [entry.title, entry.company, `${entry.from} – ${entry.to}${length}`, entry.place].filter(Boolean).join(" · ");
}

/** Months covered by some entries, a job overlapping another counted once. */
export function monthsCovered(entries: ExperienceEntry[]): number {
  const spans = entries.map((e) => [e.startIndex, e.endIndex] as const).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let open: [number, number] | null = null;
  for (const [start, end] of spans) {
    if (open && start <= open[1] + 1) open[1] = Math.max(open[1], end);
    else {
      if (open) total += open[1] - open[0] + 1;
      open = [start, end];
    }
  }
  if (open) total += open[1] - open[0] + 1;
  // The length the page shows wins over the dates for a single job.
  return entries.length === 1 && entries[0]!.months != null ? entries[0]!.months : total;
}
