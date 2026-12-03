// LinkedIn sourcing quality (owner 2026-12-03: "most profiles do not match,
// and most are already employed; put the job seekers first"). Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { detectJobSeeking, compareForOutreach, availabilityRank } from "../src/lib/sourcing/job-seeking";
import { linkedInLeadRelevance, roleTitleWords } from "../src/lib/sourcing/lead-relevance";
import { extractLead } from "../src/lib/sourcing/web-leads";
import { mapWebSearchCandidates } from "../src/lib/sourcing/candidate-mappers";
import { validateSourcingQuery } from "../src/lib/sourcing/query-policy";
import { anonymizeCandidateRecord } from "../src/lib/candidate-privacy";
import { pickTopCandidates } from "../src/lib/agents/autopilot";
import { bucketCandidates } from "../src/lib/pipeline";
import { buildSeedState, STATE_VERSION } from "../src/lib/seed";
import { normalizeWorkspaceState } from "../src/lib/store/migrations";
import type { Candidate, JobAnalysis } from "../src/lib/types";

const seed = buildSeedState();
const campaign = structuredClone(seed.campaigns[0]!);
const jd: JobAnalysis = {
  ...campaign.jobAnalysis,
  title: "Data Engineer (H/F)",
  seniority: "Senior",
  requiredSkills: ["Python", "Spark", "Airflow"],
  niceToHaveSkills: ["Kafka"],
  location: "Paris",
};
campaign.jobAnalysis = jd;

const status = (text: string) => detectJobSeeking(text)?.status ?? null;

test("a job search is read from the headline, in French and English", () => {
  assert.equal(status("Jane Doe - Data Engineer | #OpenToWork | LinkedIn"), "seeking");
  assert.equal(status("Data Engineer - Open to work"), "seeking");
  assert.equal(status("Ingénieur Data | En recherche active d’un CDI"), "seeking");
  assert.equal(status("Data Engineer Spark - En recherche"), "seeking");
  assert.equal(status("Développeur Python, à la recherche d'un nouveau poste à Lyon"), "seeking");
  assert.equal(status("Data engineer, disponible immédiatement"), "seeking");
  assert.equal(status("Looking for a new role in data engineering"), "seeking");
  assert.equal(status("Demandeuse d'emploi - Data analyst"), "seeking");
  assert.equal(status("Data Engineer · Open to new opportunities"), "open");
  assert.equal(status("Data Engineer chez Acme, à l'écoute du marché"), "open");
  assert.equal(status("Ingeniero de datos, en búsqueda activa de empleo"), "seeking");
});

test("nothing stated, a negation or a recruiter's text is not a job search", () => {
  assert.equal(status("Senior Data Engineer at Acme"), null);
  assert.equal(status("Data Engineer - not open to work right now"), null);
  assert.equal(status("Data Engineer, pas en recherche"), null);
  assert.equal(status("Talent Acquisition @ Acme - we are hiring! Looking for a new Data Engineer"), null);
  assert.equal(status("Recruteur IT - je recherche un développeur Python pour un CDI"), null);
  assert.equal(status("Open to working with startups on data platforms"), null);
  assert.equal(status(""), null);
  // An explicit badge still counts on a recruiter who is looking themselves.
  assert.equal(status("Chargée de recrutement - #OpenToWork"), "seeking");
});

test("the evidence quotes the headline segment that says it", () => {
  assert.equal(detectJobSeeking("Jane - Data Engineer | En recherche active d'un CDI | Paris")?.evidence, "En recherche active d'un CDI");
  assert.equal(detectJobSeeking("Data Engineer at Acme. Open to new opportunities in Paris. 8 years of Spark.")?.evidence, "Open to new opportunities in Paris");
});

test("an 'Open to work' segment is neither a title nor a company", () => {
  const lead = extractLead({ url: "https://www.linkedin.com/in/jane", title: "Jane Doe - #OpenToWork - Data Engineer - Acme | LinkedIn", snippet: "" }, "LinkedIn");
  assert.equal(lead.name, "Jane Doe");
  assert.equal(lead.title, "Data Engineer");
  assert.equal(lead.company, "Acme");
  assert.equal(lead.jobSeeking?.status, "seeking");
  const fr = extractLead({ url: "https://www.linkedin.com/in/paul", title: "Paul Martin - En recherche d'emploi - Ingénieur Data | LinkedIn", snippet: "" }, "LinkedIn");
  assert.equal(fr.title, "Ingénieur Data");
  assert.equal(fr.jobSeeking?.status, "seeking");
  const employed = extractLead({ url: "https://www.linkedin.com/in/eve", title: "Eve Stone - Data Engineer - Acme | LinkedIn", snippet: "" }, "LinkedIn");
  assert.equal(employed.jobSeeking, undefined);
});

test("a result must show the role: title words (French = English) or two required skills", () => {
  assert.deepEqual(roleTitleWords(jd.title, "Paris"), ["data", "developer"]);
  const lead = (title: string, snippet = "") => ({ title, company: "", snippet });
  assert.deepEqual(linkedInLeadRelevance(lead("Senior Data Engineer"), jd), { ok: true });
  assert.deepEqual(linkedInLeadRelevance(lead("Ingénieur Data"), jd), { ok: true });
  assert.deepEqual(linkedInLeadRelevance(lead("Développeuse Big Data"), jd), { ok: true });
  assert.deepEqual(linkedInLeadRelevance(lead("Backend developer", "Pipelines in Python and Spark"), jd), { ok: true });
  assert.equal(linkedInLeadRelevance(lead("Data Analyst"), jd).ok, false);
  assert.equal(linkedInLeadRelevance(lead("Backend developer", "Python APIs"), jd).ok, false, "one skill of three is not enough");
  assert.deepEqual(linkedInLeadRelevance(lead("IT Recruiter - Data Engineer roles"), jd), { ok: false, reason: "Recruiter profile, not a candidate" });
  assert.deepEqual(linkedInLeadRelevance(lead("Étudiant ingénieur data - stage"), jd), { ok: false, reason: "Student or intern profile" });
  assert.deepEqual(linkedInLeadRelevance(lead(""), jd), { ok: false, reason: "No headline to check against the role" });
  // An entry-level role accepts students.
  assert.deepEqual(linkedInLeadRelevance(lead("Data engineering student"), { ...jd, title: "Data Engineer Intern" }), { ok: true });
  // A role that is itself recruiting accepts recruiters.
  assert.deepEqual(linkedInLeadRelevance(lead("Talent Acquisition Specialist"), { ...jd, title: "Talent Acquisition Specialist", requiredSkills: [] }), { ok: true });
});

test("LinkedIn mapping leaves out poor matches and keeps the job-seeking signal", () => {
  const hits = [
    { url: "https://www.linkedin.com/in/a-fixture", title: "Ann Fixture - Data Engineer - Open to work | LinkedIn", snippet: "" },
    { url: "https://www.linkedin.com/in/b-fixture", title: "Bob Fixture - Recruiter - Acme | LinkedIn", snippet: "" },
    { url: "https://www.linkedin.com/in/c-fixture", title: "Cid Fixture - Acme | LinkedIn", snippet: "" },
    { url: "https://www.linkedin.com/in/d-fixture", title: "Dee Fixture - Data Engineer - Acme | LinkedIn", snippet: "" },
  ];
  const leads = hits.map((h) => extractLead(h, "LinkedIn"));
  const result = mapWebSearchCandidates(leads, campaign, "q", "LinkedIn", []);
  assert.deepEqual(result.accepted.map((c) => c.name), ["Ann Fixture", "Dee Fixture"]);
  assert.equal(result.accepted[0]!.jobSeeking?.status, "seeking");
  assert.equal(result.accepted[1]!.jobSeeking, undefined);
  assert.deepEqual(result.skipped.map((s) => s.reason), ["Recruiter profile, not a candidate", "No headline to check against the role"]);
  // Other web platforms show no headline in the title: not filtered.
  const so = mapWebSearchCandidates([extractLead({ url: "https://stackoverflow.com/users/1/x", title: "X - Stack Overflow", snippet: "" }, "Stack Overflow")], campaign, "q", "Stack Overflow", []);
  assert.equal(so.accepted.length, 1);
});

test("the job-seeker searches pass the sourcing policy", async () => {
  const { mock } = await import("node:test");
  mock.module("server-only", { namedExports: {} });
  const { jobSeekerQueries } = await import("../src/lib/sourcing/claude-web-search");
  const queries = jobSeekerQueries(jd.title, "Paris");
  assert.equal(queries.length, 2);
  assert.ok(queries.every((q) => !q.includes("(H/F)") && q.includes('"Data Engineer"') && q.endsWith(" Paris")));
  for (const q of queries) assert.deepEqual(validateSourcingQuery("LinkedIn", q, campaign), { ok: true }, q);
  assert.deepEqual(jobSeekerQueries("", "Paris"), []);
});

function cand(id: string, matchScore: number, jobSeeking?: Candidate["jobSeeking"]): Candidate {
  return { ...structuredClone(seed.candidates[0]!), id, campaignId: campaign.id, matchScore, stage: "Sourced", jobSeeking,
    linkedinUrl: `https://www.linkedin.com/in/${id}`, provenance: "live", createdAt: "2026-12-01T00:00:00.000Z",
    outreachHistory: [], lastContactedAt: null,
    complianceFlags: { ...seed.candidates[0]!.complianceFlags, doNotContact: false, unsubscribed: false, suppressed: false, anonymized: false } };
}

test("people looking for a job come first, then open to offers, then best match", () => {
  const list = [cand("employed", 90), cand("open", 72, { status: "open", evidence: "Open to offers" }), cand("seeker", 71, { status: "seeking", evidence: "#OpenToWork" }), cand("employed2", 95)];
  assert.deepEqual([...list].sort(compareForOutreach).map((c) => c.id), ["seeker", "open", "employed2", "employed"]);
  assert.equal(availabilityRank(list[0]!), 0);
  assert.deepEqual(bucketCandidates(list).sourced.map((c) => c.id), ["seeker", "open", "employed2", "employed"]);
});

test("the autopilot contacts job seekers first, never below its minimum score", () => {
  const state = structuredClone(seed);
  state.campaigns = [{ ...campaign, status: "Sourcing" }];
  state.outreach = [];
  state.candidates = [cand("employed", 92), cand("seeker", 75, { status: "seeking", evidence: "#OpenToWork" }), cand("weak-seeker", 40, { status: "seeking", evidence: "#OpenToWork" })];
  const picked = pickTopCandidates(state, campaign.id, { count: 3, minScore: 70 });
  assert.deepEqual(picked.map((c) => c.id), ["seeker", "employed"], "job seeker first; the minimum score still applies");
});

test("stored candidates get their signal once, and erasure removes it", () => {
  assert.equal(STATE_VERSION, 23);
  const stored = { ...cand("old", 60), jobSeeking: undefined, currentTitle: "Data Engineer | #OpenToWork", recentActivity: "" };
  const untouched = { ...cand("plain", 60), jobSeeking: undefined, currentTitle: "Data Engineer", recentActivity: "Builds Spark jobs" };
  const loaded = normalizeWorkspaceState({ ...structuredClone(seed), version: 22, campaigns: [campaign], candidates: [stored, untouched] });
  assert.equal(loaded.candidates.find((c) => c.id === "old")?.jobSeeking?.status, "seeking");
  assert.equal(loaded.candidates.find((c) => c.id === "plain")?.jobSeeking, undefined);
  const erased = anonymizeCandidateRecord({ ...stored, jobSeeking: { status: "seeking", evidence: "#OpenToWork" } });
  assert.equal(erased.jobSeeking, undefined);
  assert.ok(!JSON.stringify(erased).includes("OpenToWork"));
});
