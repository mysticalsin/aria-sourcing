import { test } from "node:test";
import assert from "node:assert/strict";
import { applyInsight, briefInsights, titleTranslations } from "../src/lib/needs/brief-insights";
import { groundLiveIntakeFields, parseIntakeJson } from "../src/lib/ai/intake";
import type { JobAnalysis } from "../src/lib/types";

const base: JobAnalysis = {
  title: "Data Engineer", department: "Data", seniority: "Senior", employmentType: "Full-time",
  locationType: "Hybrid", location: "Paris", regions: [], timezone: "", salaryMin: null, salaryMax: null,
  currency: "EUR", equity: false, requiredSkills: ["Spark", "Python", "Airflow"], niceToHaveSkills: [],
  minYearsExperience: 5, maxYearsExperience: null, education: "", industryExperience: [], companyStageTarget: [],
  teamSize: "", reportingTo: "", urgency: "Standard", validationWarnings: [],
};
const ids = (job: JobAnalysis, now = new Date("2026-12-04T00:00:00Z")) => briefInsights(job, { now }).map((i) => i.id.split(":")[0]);

test("titles translate between English and French on common patterns only", () => {
  assert.deepEqual(titleTranslations("Senior Data Engineer (H/F)"), ["Ingénieur Data"]);
  assert.deepEqual(titleTranslations("Java Developer"), ["Développeur Java"]);
  assert.deepEqual(titleTranslations("Développeur Java"), ["Java Developer"]);
  assert.deepEqual(titleTranslations("Ingénieur DevOps"), ["DevOps Engineer"]);
  assert.deepEqual(titleTranslations("Ingénieur logiciel"), ["Software Engineer"]);
  assert.deepEqual(titleTranslations("Chef de projet"), ["Project Manager"]);
  assert.deepEqual(titleTranslations("Head of Growth"), []);
});

test("a clean brief raises only the title variants a French market needs", () => {
  const insights = briefInsights(base, { now: new Date("2026-12-04T00:00:00Z") });
  assert.deepEqual(insights.map((i) => i.id.split(":")[0]), ["title-variants"]);
  const variants = insights[0]!;
  assert.equal(variants.kind, "suggestion");
  assert.deepEqual(applyInsight(base, variants).titleVariants, ["Ingénieur Data"]);
  // Once applied, the suggestion is gone.
  assert.deepEqual(ids(applyInsight(base, variants)), []);
});

test("a role outside French-speaking markets gets no translation", () => {
  assert.deepEqual(ids({ ...base, location: "Berlin" }), []);
});

test("place questions: missing, unknown, remote without a country", () => {
  assert.ok(ids({ ...base, location: "" }).includes("place-missing"));
  assert.ok(ids({ ...base, location: "Atlantis" }).includes("place-unknown"));
  assert.ok(ids({ ...base, location: "", locationType: "Remote" }).includes("remote-where"));
  assert.ok(!ids({ ...base, location: "", locationType: "Remote", regions: ["Europe"] }).includes("remote-where"));
});

test("contradictions and skill counts", () => {
  assert.ok(ids({ ...base, seniority: "Junior", minYearsExperience: 6 }).includes("junior-years"));
  assert.ok(ids({ ...base, seniority: "Lead", minYearsExperience: null, maxYearsExperience: 2 }).includes("senior-years"));
  assert.ok(ids({ ...base, minYearsExperience: 8, maxYearsExperience: 3 }).includes("years-inverted"));
  assert.ok(ids({ ...base, salaryMin: 70_000, salaryMax: 50_000 }).includes("salary-inverted"));
  assert.ok(ids({ ...base, requiredSkills: ["Spark"] }).includes("one-required"));
  const many = { ...base, requiredSkills: ["A1", "B2", "C3", "D4", "E5", "F6", "G7", "H8", "I9"] };
  const tooMany = briefInsights(many).find((i) => i.id.startsWith("too-many-required"))!;
  const applied = applyInsight(many, tooMany);
  assert.deepEqual(applied.requiredSkills, ["A1", "B2", "C3", "D4", "E5"]);
  assert.deepEqual(applied.niceToHaveSkills, ["F6", "G7", "H8", "I9"]);
  const level = briefInsights({ ...base, title: "Senior Data Engineer", seniority: "Unspecified" }).find((i) => i.id.startsWith("title-level"))!;
  assert.equal(applyInsight(base, level).seniority, "Senior");
});

test("a start sooner than notice periods is a risk, not for freelancers", () => {
  const now = new Date("2026-12-04T00:00:00Z");
  assert.ok(ids({ ...base, expectedStartDate: "2026-12-20" }, now).includes("notice"));
  assert.ok(!ids({ ...base, expectedStartDate: "2027-04-01" }, now).includes("notice"));
  assert.ok(!ids({ ...base, expectedStartDate: "2026-12-20", employmentType: "Contract" }, now).includes("notice"));
  assert.ok(ids({ ...base, urgency: "ASAP" }, now).includes("notice"));
});

test("the brief reader's insights must quote the brief; its title ideas are offered, not applied", () => {
  const source = "Senior Data Engineer à Paris. Must have Spark and Kafka. Salary 45k.";
  const raw = parseIntakeJson(JSON.stringify({
    title: "Data Engineer", titleVariants: ["Ingénieur Big Data", "Data Platform Engineer"],
    insights: [
      { kind: "risk", message: "45k is low for a senior data engineer in Paris.", quote: "Salary 45k" },
      { kind: "question", message: "Is Kafka a must-have or a plus?", quote: "Kafka" },
      { kind: "risk", message: "Invented claim.", quote: "remote from Lisbon" },
      { kind: "decision", message: "Wrong kind.", quote: "" },
    ],
  }))!;
  const grounded = groundLiveIntakeFields(raw, source);
  assert.deepEqual(grounded.insights?.map((i) => i.quote), ["Salary 45k", "Kafka"]);
  assert.deepEqual(grounded.titleVariants, ["Ingénieur Big Data", "Data Platform Engineer"]);
  const insights = briefInsights(base, { ai: grounded.insights, suggestedTitleVariants: grounded.titleVariants });
  const variants = insights.find((i) => i.id.startsWith("title-variants"))!;
  assert.equal(variants.source, "ai");
  assert.match(variants.message, /Ingénieur Big Data/);
  assert.equal(insights.filter((i) => i.source === "ai" && i.quote).length, 2);
  // Nothing was applied to the brief.
  assert.equal(base.titleVariants, undefined);
});
