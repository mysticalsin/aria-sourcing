import type {
  CompanyStage,
  IntakeIntent,
  JobAnalysis,
  Seniority,
  SystemSettings,
  Urgency,
  ValidationWarning,
} from "@/lib/types";
import {
  COMPANY_STAGES,
  EMPLOYMENT_TYPES,
  INTAKE_INTENTS,
  LOCATION_TYPES,
  SENIORITY_LEVELS,
  URGENCY_LEVELS,
} from "@/lib/types";
import { evaluateNeedReadiness } from "@/lib/needs/readiness";
import { workModeStatedIn } from "@/lib/needs/work-mode";
import type { AiBriefInsight } from "@/lib/needs/brief-insights";
import { buildClarificationEmail, parseEmailAndJD, type ParsedIntake } from "@/lib/mock-ai";
import { resolveAiProvider } from "./provider";
import { aiGenerate } from "./generate";

/* ============================================================================
   Live intake / JD parsing — client helper.

   parseEmailAndJD (the regex heuristic in mock-ai.ts) is the canonical fallback:
   it is always computed first and returned unchanged whenever no cloud provider
   is configured, the live call fails, or the reply isn't usable JSON. This
   mirrors the same three-layer fallback generateOutreachLive uses for outreach
   drafting and classifyAndStoreReply uses for reply classification (store.ts) —
   this is TEXT EXTRACTION ONLY, routed over the existing /api/ai/chat proxy's
   "chat" task (no dedicated "parse" task/route — the prompt below is fully
   self-contained, so the generic chat system prompt is enough). Never creates,
   sends, or contacts anything; the intake page still requires an explicit
   "Create campaign" click from the human.
   ========================================================================== */

function pickEnum<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
}
function pickString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
function pickStringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((v) => typeof v === "string")
    ? value.map((v) => (v as string).trim()).filter(Boolean)
    : undefined;
}
function pickNumberOrNull(value: unknown): number | null | undefined {
  if (value === null) return null;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
function pickBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}
function pickEmail(value: unknown): string | undefined {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? value.trim() : undefined;
}

/** Every field optional — an absent/invalid field falls back to the heuristic's
 *  value in parseIntakeLive. Only fields that pass strict type/enum validation
 *  survive parseIntakeJson, so a hallucinated shape can't corrupt state. */
interface LiveIntakeFields {
  senderName?: string;
  senderEmail?: string;
  intent?: IntakeIntent;
  urgency?: Urgency;
  title?: string;
  department?: string;
  seniority?: Seniority;
  employmentType?: JobAnalysis["employmentType"];
  locationType?: JobAnalysis["locationType"];
  location?: string;
  regions?: string[];
  timezone?: string;
  salaryMin?: number | null;
  salaryMax?: number | null;
  currency?: string;
  equity?: boolean;
  requiredSkills?: string[];
  niceToHaveSkills?: string[];
  minYearsExperience?: number | null;
  maxYearsExperience?: number | null;
  education?: string;
  industryExperience?: string[];
  companyStageTarget?: CompanyStage[];
  teamSize?: string;
  reportingTo?: string;
  language?: string;
  /** Suggestions for the recruiter, not facts from the text. */
  titleVariants?: string[];
  insights?: AiBriefInsight[];
}

/** Self-contained JSON-extraction prompt — carries its own output-format
 *  instructions, so it doesn't depend on a task-specific system prompt. */
export function buildIntakeParsePrompt(text: string): string {
  return [
    "Extract a structured hiring brief from the recruiter email / job description below. " +
      "titleVariants are suggestions for the recruiter, not facts from the text. " +
      "insights: up to 5 things the recruiter may not have anticipated and should decide: a contradiction in the brief, a missing fact that changes who to search (work place, level, must-have skills, language), or a consequence for the search (a rare skill combination, the location, notice periods, salary against the level). " +
      "kind is question (to ask the hiring manager), risk (may make the search fail) or suggestion (a change to consider). " +
      "Each message is one or two plain sentences to the recruiter; it proposes, it never decides. quote copies the brief's exact words the insight relies on, or \"\" when it is about something missing. No insight that merely restates a field.",
    "Reply with JSON only — no prose, no markdown fences, no commentary — matching exactly this shape " +
      '(use null for an unknown number, "" for an unknown string, [] for an unknown list; never invent ' +
      "specifics — names, numbers, companies — that aren't stated in the text):",
    JSON.stringify(
      {
        senderName: "string",
        senderEmail: "string",
        intent: "New Role | Backfill | Urgent Hire | Exploratory",
        urgency: "ASAP | Critical | Urgent | This Week | Standard",
        title: "string",
        department: "string",
        seniority: "Junior | Mid | Senior | Staff | Principal | Lead | Director",
        employmentType: "Full-time | Contract | Part-time",
        locationType: "Remote | Hybrid | On-site",
        location: "the city or area where the person will work, exactly as the text writes it (e.g. Paris, Lyon, Île-de-France), \"\" when not stated",
        regions: ["string"],
        timezone: "string",
        salaryMin: "number|null",
        salaryMax: "number|null",
        currency: "string",
        equity: "boolean",
        requiredSkills: ["string"],
        niceToHaveSkills: ["string"],
        minYearsExperience: "number|null",
        maxYearsExperience: "number|null",
        education: "string",
        industryExperience: ["string"],
        companyStageTarget: ["Seed | Series A | Series B | Series C+ | Public | Enterprise"],
        teamSize: "string",
        reportingTo: "string",
        language: "ISO 639-1 code, e.g. en",
        titleVariants: ["up to 4 other job titles people doing this job write on LinkedIn, in the brief's language and in English"],
        insights: [{ kind: "question | risk | suggestion", message: "string", quote: "string" }],
      },
      null,
      2,
    ),
    "",
    "TEXT:",
    text.slice(0, 12_000),
  ].join("\n");
}

/** Tolerant JSON parse + per-field validation. Returns null only when the reply
 *  has no usable JSON object at all — caller then falls back entirely to the
 *  heuristic. Mirrors parseOutreachDraft's tolerant-parse contract. */
export function parseIntakeJson(text: string): LiveIntakeFields | null {
  const trimmed = (text ?? "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "");
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;

  return {
    senderName: pickString(o.senderName),
    senderEmail: pickEmail(o.senderEmail),
    intent: pickEnum(o.intent, INTAKE_INTENTS),
    urgency: pickEnum(o.urgency, URGENCY_LEVELS),
    title: pickString(o.title),
    department: pickString(o.department),
    seniority: pickEnum(o.seniority, SENIORITY_LEVELS),
    employmentType: pickEnum(o.employmentType, EMPLOYMENT_TYPES),
    locationType: pickEnum(o.locationType, LOCATION_TYPES),
    location: pickString(o.location),
    regions: pickStringArray(o.regions),
    timezone: pickString(o.timezone),
    salaryMin: pickNumberOrNull(o.salaryMin),
    salaryMax: pickNumberOrNull(o.salaryMax),
    currency: pickString(o.currency),
    equity: pickBoolean(o.equity),
    requiredSkills: pickStringArray(o.requiredSkills),
    niceToHaveSkills: pickStringArray(o.niceToHaveSkills),
    minYearsExperience: pickNumberOrNull(o.minYearsExperience),
    maxYearsExperience: pickNumberOrNull(o.maxYearsExperience),
    education: pickString(o.education),
    industryExperience: pickStringArray(o.industryExperience),
    companyStageTarget: pickStringArray(o.companyStageTarget)?.filter((s): s is CompanyStage =>
      (COMPANY_STAGES as readonly string[]).includes(s),
    ),
    teamSize: pickString(o.teamSize),
    reportingTo: pickString(o.reportingTo),
    language: pickString(o.language),
    titleVariants: pickStringArray(o.titleVariants)?.map((t) => t.trim()).filter((t) => t && t.length <= 80).slice(0, 4),
    insights: pickInsights(o.insights),
  };
}

function pickInsights(value: unknown): AiBriefInsight[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const kinds = new Set(["question", "risk", "suggestion"]);
  return value
    .filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === "object")
    .map((v) => ({
      kind: typeof v.kind === "string" && kinds.has(v.kind) ? (v.kind as AiBriefInsight["kind"]) : null,
      message: typeof v.message === "string" ? v.message.trim().slice(0, 400) : "",
      quote: typeof v.quote === "string" ? v.quote.trim().slice(0, 200) : "",
    }))
    .filter((v): v is AiBriefInsight => v.kind !== null && v.message.length > 0)
    .slice(0, 5);
}

function claimAppearsInSource(value: string | undefined, source: string): boolean {
  if (!value) return false;
  const raw = value.trim().toLowerCase();
  if (!raw) return false;
  if (source.toLowerCase().includes(raw)) return true;
  const normalize = (text: string) =>
    text.toLowerCase().replace(/[^a-z0-9+#.]+/g, " ").trim().replace(/\s+/g, " ");
  return normalize(source).includes(normalize(value));
}

/**
 * A skill the model reworded from the text ("Murex Pricing" for "Murex Front
 * Office tools on MX.III (Pricing, ...)") is still grounded when every one of
 * its words is in the text. A word the text never uses ("Kubernetes") still
 * drops it, so nothing is invented.
 */
function skillAppearsInSource(value: string | undefined, source: string): boolean {
  if (claimAppearsInSource(value, source)) return true;
  const words = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9+#.]+/g, " ")
      .split(" ")
      .map((word) => word.replace(/^\.+|\.+$/g, ""))
      .filter(Boolean);
  const claimWords = words(value ?? "");
  if (claimWords.length === 0) return false;
  const sourceWords = new Set(words(source));
  return claimWords.every((word) => sourceWords.has(word) || sourceWords.has(`${word}s`));
}

function numberAppearsInSource(value: number | null | undefined, source: string): boolean {
  if (value == null) return false;
  if (source.includes(String(value))) return true;
  return value % 1_000 === 0 && new RegExp(`\\b${value / 1_000}\\s*k\\b`, "i").test(source);
}

export function groundLiveIntakeFields(
  fields: LiveIntakeFields,
  source: string,
): LiveIntakeFields {
  const supported = (value: string | undefined) =>
    value && claimAppearsInSource(value, source) ? value : undefined;
  const supportedList = (values: string[] | undefined) =>
    values?.filter((value) => claimAppearsInSource(value, source));
  const supportedSkills = (values: string[] | undefined) =>
    values?.filter((value) => skillAppearsInSource(value, source));
  const sourceLower = source.toLowerCase();
  const seniority = fields.seniority &&
    (claimAppearsInSource(fields.seniority, source) ||
      (fields.seniority === "Mid" && /\bmid[- ]level\b|\bintermediate\b/i.test(source)))
      ? fields.seniority
      : undefined;
  const employmentType = fields.employmentType &&
    ((fields.employmentType === "Contract" && /\bcontract|contractor|freelance|day rate\b/i.test(source)) ||
      (fields.employmentType === "Part-time" && /\bpart[- ]time\b/i.test(source)) ||
      (fields.employmentType === "Full-time" && /\bfull[- ]time\b|\bpermanent\b/i.test(source)))
      ? fields.employmentType
      : undefined;
  const locationType = fields.locationType && workModeStatedIn(fields.locationType, source)
    ? fields.locationType
    : undefined;
  const companyStageTarget = fields.companyStageTarget?.filter((stage) => {
    if (stage === "Series C+") return /series\s*[c-z]/i.test(source);
    return claimAppearsInSource(stage, source);
  });

  return {
    senderName: supported(fields.senderName),
    senderEmail: supported(fields.senderEmail),
    intent: undefined,
    urgency: undefined,
    title: supported(fields.title),
    department: supported(fields.department),
    seniority,
    employmentType,
    locationType,
    location: supported(fields.location),
    regions: supportedList(fields.regions),
    timezone: supported(fields.timezone),
    salaryMin: numberAppearsInSource(fields.salaryMin, source) ? fields.salaryMin : undefined,
    salaryMax: numberAppearsInSource(fields.salaryMax, source) ? fields.salaryMax : undefined,
    currency:
      supported(fields.currency) ??
      (fields.currency === "EUR" && source.includes("€") ? "EUR" : undefined) ??
      (fields.currency === "GBP" && source.includes("£") ? "GBP" : undefined) ??
      (fields.currency === "USD" && source.includes("$") ? "USD" : undefined),
    equity: fields.equity && /equity|options|esop|stock/i.test(sourceLower) ? true : undefined,
    requiredSkills: supportedSkills(fields.requiredSkills),
    niceToHaveSkills: supportedSkills(fields.niceToHaveSkills),
    minYearsExperience: numberAppearsInSource(fields.minYearsExperience, source)
      ? fields.minYearsExperience
      : undefined,
    maxYearsExperience: numberAppearsInSource(fields.maxYearsExperience, source)
      ? fields.maxYearsExperience
      : undefined,
    education: supported(fields.education),
    industryExperience: supportedList(fields.industryExperience),
    companyStageTarget,
    teamSize: supported(fields.teamSize),
    reportingTo: supported(fields.reportingTo),
    language: supported(fields.language),
    // Title variants are offered as suggestions, never applied, so they need
    // not appear in the text; an insight that quotes the brief must quote it.
    titleVariants: fields.titleVariants,
    insights: fields.insights?.filter((i) => !i.quote || claimAppearsInSource(i.quote, source)),
  };
}

/** Exported so callers (e.g. the intake page) can recompute warnings live from
 *  edited job-analysis state instead of relying on the frozen parse-time list. */
export function deriveValidationWarnings(
  job: Pick<
    JobAnalysis,
    | "title"
    | "seniority"
    | "employmentType"
    | "locationType"
    | "salaryMin"
    | "salaryMax"
    | "requiredSkills"
    | "minYearsExperience"
  >,
): ValidationWarning[] {
  const warnings: ValidationWarning[] = [...evaluateNeedReadiness(job).issues];
  if (job.salaryMin == null && job.salaryMax == null)
    warnings.push({ field: "salary", severity: "warning", message: "No salary range provided." });
  if (job.requiredSkills.length > 0 && job.requiredSkills.length < 3)
    warnings.push({
      field: "requiredSkills",
      severity: "warning",
      message: "Fewer than 3 required skills were stated. Confirm whether the brief is complete.",
    });
  if (job.minYearsExperience == null)
    warnings.push({ field: "experience", severity: "warning", message: "No years-of-experience band specified." });
  return warnings;
}

/**
 * Live intake parse. `parseEmailAndJD` (the heuristic) is computed first and is
 * the canonical fallback — returned unchanged whenever no cloud provider is
 * configured, the live call errors/fails, or the reply isn't usable JSON.
 * On a usable reply, only the fields the model actually supplied (validated
 * against the same enums/shape the heuristic returns) override the heuristic's;
 * anything omitted or invalid keeps the heuristic value. Never throws.
 */
export async function parseIntakeLive(
  settings: SystemSettings,
  input: { email: string; jd?: string },
): Promise<ParsedIntake> {
  const mock = parseEmailAndJD(input);

  // Extraction tier (Haiku by default) with a schema-constrained answer.
  const aiCfg = resolveAiProvider(settings, "extraction");
  if (!aiCfg) {
    return {
      ...mock,
      providerWarning: "No cloud parser is configured. Only facts present in the submitted brief were extracted.",
    };
  }

  const prompt = buildIntakeParsePrompt(`${input.email}\n${input.jd ?? ""}`);

  const genInput: Parameters<typeof aiGenerate>[0] = {
    task: "extract",
    activity: "brief-extraction",
    prompt,
    provider: aiCfg.provider,
    model: aiCfg.model,
    baseUrl: aiCfg.baseUrl,
    apiKeyId: aiCfg.apiKeyId,
  };

  let result: Awaited<ReturnType<typeof aiGenerate>>;
  try {
    result = await aiGenerate(genInput);
  } catch {
    return {
      ...mock,
      providerWarning: "The cloud parser could not be reached. Only facts present in the submitted brief were extracted.",
    };
  }
  if (!result.ok || !result.text) {
    return {
      ...mock,
      providerWarning: "The cloud parser did not complete. Only facts present in the submitted brief were extracted.",
    };
  }

  const parsedFields = parseIntakeJson(result.text);
  if (!parsedFields) {
    return {
      ...mock,
      providerWarning: "The cloud parser returned an invalid result. Only facts present in the submitted brief were extracted.",
    };
  }
  const fields = groundLiveIntakeFields(parsedFields, `${input.email}\n${input.jd ?? ""}`);

  const jobFields = {
    title: fields.title ?? mock.jobAnalysis.title,
    department: fields.department ?? mock.jobAnalysis.department,
    seniority: fields.seniority ?? mock.jobAnalysis.seniority,
    employmentType: fields.employmentType ?? mock.jobAnalysis.employmentType,
    locationType: fields.locationType ?? mock.jobAnalysis.locationType,
    regions: fields.regions?.length ? fields.regions : mock.jobAnalysis.regions,
    timezone: fields.timezone ?? mock.jobAnalysis.timezone,
    salaryMin: fields.salaryMin !== undefined ? fields.salaryMin : mock.jobAnalysis.salaryMin,
    salaryMax: fields.salaryMax !== undefined ? fields.salaryMax : mock.jobAnalysis.salaryMax,
    currency: fields.currency ?? mock.jobAnalysis.currency,
    equity: fields.equity ?? mock.jobAnalysis.equity,
    requiredSkills: fields.requiredSkills?.length ? fields.requiredSkills : mock.jobAnalysis.requiredSkills,
    niceToHaveSkills: fields.niceToHaveSkills ?? mock.jobAnalysis.niceToHaveSkills,
    minYearsExperience:
      fields.minYearsExperience !== undefined ? fields.minYearsExperience : mock.jobAnalysis.minYearsExperience,
    maxYearsExperience:
      fields.maxYearsExperience !== undefined ? fields.maxYearsExperience : mock.jobAnalysis.maxYearsExperience,
    education: fields.education ?? mock.jobAnalysis.education,
    industryExperience: fields.industryExperience ?? mock.jobAnalysis.industryExperience,
    companyStageTarget: fields.companyStageTarget?.length ? fields.companyStageTarget : mock.jobAnalysis.companyStageTarget,
    teamSize: fields.teamSize ?? mock.jobAnalysis.teamSize,
    reportingTo: fields.reportingTo ?? mock.jobAnalysis.reportingTo,
    urgency: fields.urgency ?? mock.jobAnalysis.urgency,
    language: fields.language ?? mock.jobAnalysis.language,
  };
  // The place and start date the text states: the model's reading when it is
  // in the text, else the heuristic's. Without them sourcing searches nowhere
  // in particular.
  const location = fields.location ?? mock.jobAnalysis.location;
  const validationWarnings = deriveValidationWarnings(jobFields);
  const jobAnalysis: JobAnalysis = {
    ...jobFields,
    ...(location ? { location } : {}),
    ...(mock.jobAnalysis.expectedStartDate !== undefined ? { expectedStartDate: mock.jobAnalysis.expectedStartDate } : {}),
    validationWarnings,
  };

  const senderName = fields.senderName ?? mock.sender.name;
  const senderEmail = fields.senderEmail ?? mock.sender.email;
  const intent = fields.intent ?? mock.intent;
  const urgency = fields.urgency ?? mock.urgency;
  const hasCritical = validationWarnings.some((w) => w.severity === "critical");

  return {
    sender: { name: senderName, email: senderEmail },
    intent,
    urgency,
    jobAnalysis,
    validationWarnings,
    clarificationDraft: hasCritical ? buildClarificationEmail(senderName, jobAnalysis, validationWarnings) : null,
    confidence: {
      title: fields.title ? 0.9 : mock.confidence.title,
      salary: fields.salaryMin !== undefined || fields.salaryMax !== undefined ? 0.9 : mock.confidence.salary,
      skills: fields.requiredSkills?.length ? 0.9 : mock.confidence.skills,
      location: fields.locationType ? 0.9 : mock.confidence.location,
      seniority: fields.seniority ? 0.9 : mock.confidence.seniority,
    },
    extractionMode: "cloud",
    ...(fields.insights?.length ? { insights: fields.insights } : {}),
    ...(fields.titleVariants?.length ? { suggestedTitleVariants: fields.titleVariants } : {}),
  };
}
