import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { JobAnalysis } from "../src/lib/types";
import type { CandidateMappingCampaign } from "../src/lib/sourcing/candidate-mappers";
import { DEFAULT_SCORING_WEIGHTS } from "../src/lib/scoring";
import { SourcePlanSchema, orderedSteps } from "../src/lib/sourcing/unified-contract";
mock.module("server-only", { namedExports: {} });
const { searchStackOverflow, stackOverflowQuery, stackOverflowTag, tagsOf } = await import("../src/lib/sourcing/stack-overflow");
const { clearDiscoveryCriteria } = await import("../src/lib/sourcing/provider-egress");
const { mapWebSearchCandidates } = await import("../src/lib/sourcing/candidate-mappers");

const jd = {
  title: "Data Engineer", department: "Data", seniority: "Senior", employmentType: "Full-time", locationType: "Hybrid",
  location: "Paris", regions: [], timezone: "", salaryMin: null, salaryMax: null, currency: "EUR", equity: false,
  requiredSkills: ["Python", "Spark"], niceToHaveSkills: [], minYearsExperience: null, maxYearsExperience: null,
  education: "", industryExperience: [], companyStageTarget: [], teamSize: "", reportingTo: "", urgency: "Standard",
  validationWarnings: [],
} satisfies JobAnalysis;
const campaign: CandidateMappingCampaign = { id: "c1", jobAnalysis: jd, scoringWeights: DEFAULT_SCORING_WEIGHTS, sourcingStrategy: { excludedCompanies: [] } };

const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function withFetch(responses: Response[], run: (urls: string[]) => Promise<void>) {
  const real = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = async (input) => {
    urls.push(String(input));
    const next = responses.shift();
    if (!next) throw new Error("unexpected request");
    return next;
  };
  try { await run(urls); } finally { globalThis.fetch = real; }
}

test("skills become Stack Overflow tags", () => {
  assert.equal(stackOverflowTag("Spark"), "apache-spark");
  assert.equal(stackOverflowTag("React"), "reactjs");
  assert.equal(stackOverflowTag("Machine Learning"), "machine-learning");
  assert.equal(stackOverflowTag("<script>"), null);
  assert.equal(stackOverflowQuery(["Python", "Spark", "Kafka", "Airflow"]), "python apache-spark apache-kafka");
  assert.deepEqual(tagsOf("python; apache-spark,  x y z"), ["python", "apache-spark", "x"]);
});

test("the plan accepts Stack Overflow, capped like GitHub, after the other sources", () => {
  const plan = [{ source: "StackOverflow" as const, query: "python", limit: 40 }, { source: "WebSearch" as const, query: "q", limit: 40 }];
  assert.equal(SourcePlanSchema.safeParse(plan).success, true);
  const steps = orderedSteps(plan);
  assert.deepEqual(steps.map((s) => [s.source, s.limit]), [["WebSearch", 40], ["StackOverflow", 20]]);
});

test("the policy clears only role-bound tags for the Stack Exchange host", () => {
  assert.equal(clearDiscoveryCriteria("Stack Overflow", { query: "python apache-spark" }, campaign).ok, true);
  assert.equal(clearDiscoveryCriteria("Stack Overflow", { query: "cooking" }, campaign).ok, false);
});

test("top answerers become profile leads with their stated place; inactive ones are left out", async () => {
  const now = Date.parse("2026-12-04T00:00:00Z");
  const answerer = (id: number, score: number) => ({ user: { user_id: id, user_type: "registered", display_name: `u${id}` }, score, post_count: 3 });
  const cleared = clearDiscoveryCriteria("Stack Overflow", { query: "python" }, campaign);
  assert.ok(cleared.ok);
  await withFetch([
    json({ items: [answerer(1, 50), answerer(2, 10)] }),
    json({ items: [answerer(2, 900), answerer(3, 400)] }),
    json({ items: [
      { user_id: 1, display_name: "Ana &amp; Co", link: "https://stackoverflow.com/users/1/ana", location: "Paris, France", reputation: 12000, last_access_date: now / 1000 - 86400, website_url: "https://ana.dev" },
      { user_id: 2, display_name: "Ben", link: "https://stackoverflow.com/users/2/ben", location: "Lyon, France", reputation: 90000, last_access_date: now / 1000 - 3600 },
      { user_id: 3, display_name: "Old", link: "https://stackoverflow.com/users/3/old", location: "Paris", reputation: 5000, last_access_date: now / 1000 - 400 * 86400 },
    ] }),
  ], async (urls) => {
    const leads = await searchStackOverflow(cleared.clearance, ["python"], 5, "", undefined, now);
    assert.equal(urls.length, 3);
    assert.ok(urls.every((u) => new URL(u).hostname === "api.stackexchange.com"));
    assert.match(urls[0]!, /\/tags\/python\/top-answerers\/month\?site=stackoverflow/);
    // Ben: 10 this month (x5) + 900 all time; Ana: 50 this month (x5).
    assert.deepEqual(leads.map((l) => l.name), ["Ben", "Ana & Co"]);
    assert.equal(leads[1]!.location, "Paris, France");
    assert.match(leads[1]!.snippet, /Top answerer on Stack Overflow for python/);
    const mapped = mapWebSearchCandidates(leads, campaign, "python", "Stack Overflow", []);
    assert.deepEqual(mapped.accepted.map((c) => c.name), ["Ana & Co"]);
    assert.equal(mapped.accepted[0]!.sourceUrl, "https://stackoverflow.com/users/1/ana");
    assert.equal(mapped.accepted[0]!.sourcePlatform, "Stack Overflow");
    assert.match(mapped.skipped[0]!.reason, /Lyon/);
  });
});

test("an API error is reported, never turned into an empty success", async () => {
  const cleared = clearDiscoveryCriteria("Stack Overflow", { query: "python" }, campaign);
  assert.ok(cleared.ok);
  await withFetch([json({ error_id: 502, error_name: "throttle_violation" }, 400)], async () => {
    await assert.rejects(searchStackOverflow(cleared.clearance, ["python"], 5, ""), /Stack Exchange API 400/);
  });
});
