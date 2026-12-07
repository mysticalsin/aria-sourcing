import { test } from "node:test";
import assert from "node:assert/strict";
import { experienceQueries, linkedInSearchPlan, placePhrases, searchableRole, searcherLocation, seniorityQueries } from "../src/lib/sourcing/linkedin-search-plan";
import { mapGithubCandidates, mapWebSearchCandidates, type CandidateMappingCampaign } from "../src/lib/sourcing/candidate-mappers";
import { cleanSnippet, extractLead, looksLikeLocation, placeInText, structuredProfile } from "../src/lib/sourcing/web-leads";
import { validateSourcingQuery } from "../src/lib/sourcing/query-policy";
import { DEFAULT_SCORING_WEIGHTS } from "../src/lib/scoring";
import type { JobAnalysis } from "../src/lib/types";

const jd: JobAnalysis = {
  title: "Data Engineer", department: "Data", seniority: "Senior", employmentType: "Full-time",
  locationType: "Hybrid", location: "Paris", regions: [], timezone: "", salaryMin: null, salaryMax: null,
  currency: "EUR", equity: false, requiredSkills: ["Spark", "Python", "Airflow"], niceToHaveSkills: [],
  minYearsExperience: null, maxYearsExperience: null, education: "", industryExperience: [], companyStageTarget: [],
  teamSize: "", reportingTo: "", urgency: "Standard", validationWarnings: [],
  titleVariants: ["Ingénieur Data"],
};
const campaign: CandidateMappingCampaign = {
  id: "camp-1", jobAnalysis: jd, scoringWeights: DEFAULT_SCORING_WEIGHTS, sourcingStrategy: { excludedCompanies: [] },
};

test("the plan searches the title, its approved variants and the place as LinkedIn writes it", () => {
  const plan = linkedInSearchPlan({ reviewedQuery: '"Data Engineer" Spark', jd, budget: 10 });
  assert.equal(plan.searches[0], '"Data Engineer" Spark');
  assert.ok(plan.searches.includes('"Data Engineer" Paris'));
  assert.ok(plan.searches.includes('"Ingénieur Data" Paris'));
  assert.ok(plan.searches.some((q) => q.includes("Île-de-France")));
  assert.ok(plan.searches.length <= 10 - plan.jobSeekerSearches.length);
  assert.equal(plan.jobSeekerSearches.length, 2);
  assert.match(plan.jobSeekerSearches[0]!, /Paris$/);
  // Every planned search passes the role policy, variants included.
  for (const q of [...plan.searches, ...plan.jobSeekerSearches]) {
    assert.ok(validateSourcingQuery("LinkedIn", q, campaign).ok, q);
  }
});

test("a later run starts on other variants", () => {
  const a = linkedInSearchPlan({ reviewedQuery: "x Data", jd, budget: 5, offset: 0 });
  const b = linkedInSearchPlan({ reviewedQuery: "x Data", jd, budget: 5, offset: 1 });
  assert.notDeepEqual(a.searches.slice(1), b.searches.slice(1));
});

test("places and searcher location follow the brief", () => {
  assert.deepEqual(placePhrases(jd).slice(0, 2), ["Paris", "Île-de-France"]);
  assert.deepEqual(searcherLocation(jd), { city: "Paris", country: "FR" });
  assert.deepEqual(searcherLocation({ ...jd, locationType: "Remote" }), { country: "FR" });
  // Morocco is not localised by the search provider: no searcher location.
  assert.equal(searcherLocation({ ...jd, location: "Casablanca" }), null);
  assert.equal(searcherLocation({ ...jd, location: "" }), null);
});

test("an approved title variant counts as the role for the query policy", () => {
  const without = { ...campaign, jobAnalysis: { ...jd, titleVariants: [] } };
  assert.equal(validateSourcingQuery("LinkedIn", "Ingénieur Big Data", without).ok, true); // "data" is a title word
  assert.equal(validateSourcingQuery("LinkedIn", '"Analyste BI" Paris', without).ok, false);
  const withVariant = { ...campaign, jobAnalysis: { ...jd, titleVariants: ["Analyste BI"] } };
  assert.equal(validateSourcingQuery("LinkedIn", '"Analyste BI" Paris', withVariant).ok, true);
});

test("LinkedIn results outside the search area are skipped with the reason", () => {
  const leads = [
    extractLead({ url: "https://www.linkedin.com/in/a-fixture", title: "Ana Fixture - Data Engineer - Acme | LinkedIn", snippet: "Data Engineer · Lyon et périphérie" }, "LinkedIn"),
    extractLead({ url: "https://www.linkedin.com/in/b-fixture", title: "Ben Fixture - Data Engineer - Acme | LinkedIn", snippet: "Data Engineer · Boulogne-Billancourt, Île-de-France, France" }, "LinkedIn"),
    extractLead({ url: "https://www.linkedin.com/in/c-fixture", title: "Cal Fixture - Data Engineer - Acme | LinkedIn", snippet: "Data Engineer at Acme", countryHint: "DE" }, "LinkedIn"),
    extractLead({ url: "https://www.linkedin.com/in/d-fixture", title: "Dee Fixture - Data Engineer - Acme | LinkedIn", snippet: "Spark and Python" }, "LinkedIn"),
  ];
  assert.equal(leads[0]!.location, "Lyon et périphérie");
  const result = mapWebSearchCandidates(leads, campaign, "q", "LinkedIn", []);
  assert.deepEqual(result.accepted.map((c) => c.name).sort(), ["Ben Fixture", "Dee Fixture"]);
  const reasons = Object.fromEntries(result.skipped.map((s) => [s.name, s.reason]));
  assert.match(reasons["Ana Fixture"]!, /Lyon, 39\d km from Paris/);
  assert.match(reasons["Cal Fixture"]!, /LinkedIn page for Germany/);
});

test("GitHub users outside the search area are skipped too", () => {
  const user = (login: string, location: string | null) => ({ login, name: login, email: null, bio: "Spark", company: null, location,
    blog: null, createdAt: null, htmlUrl: `https://github.com/${login}`, publicRepos: 3, followers: 1, topLanguage: "Python" });
  const result = mapGithubCandidates([user("paris-dev", "Paris, France"), user("tokyo-dev", "Tokyo, Japan"), user("nowhere-dev", null)], campaign, "q", []);
  assert.deepEqual(result.accepted.map((c) => c.name).sort(), ["nowhere-dev", "paris-dev"]);
  assert.match(result.skipped[0]!.reason, /Tokyo/);
});

test("location segments are recognised by the gazetteer, company names are not", () => {
  assert.equal(looksLikeLocation("Lyon et périphérie"), true);
  assert.equal(looksLikeLocation("Bruxelles"), true);
  assert.equal(looksLikeLocation("Air France"), false);
  assert.equal(looksLikeLocation("Data Engineer Paris"), false);
});

test("a search phrase leaves out level words and gender asides", () => {
  assert.equal(searchableRole("Ingénieur DevOps Senior (H/F)"), "Ingénieur DevOps");
  assert.equal(searchableRole("Senior Data Engineer"), "Data Engineer");
  assert.equal(searchableRole("Développeur Java confirmé F/H"), "Développeur Java F/H");
  assert.equal(searchableRole("Lead DevOps"), "Lead DevOps");
  assert.equal(searchableRole("Senior"), "Senior");
});

test("a profile titled only \"Name - Company\" is kept when several role searches returned it", async () => {
  const devops: JobAnalysis = { ...jd, title: "Ingénieur DevOps Senior (H/F)", location: "Lyon", requiredSkills: ["Kubernetes", "Terraform"], titleVariants: ["DevOps Engineer"] };
  const c = { ...campaign, jobAnalysis: devops };
  const lead = (name: string, queries: string[], snippet = "") => extractLead({ url: `https://fr.linkedin.com/in/${name.toLowerCase()}-x`, title: `${name} Fixture - Mantu | LinkedIn`, snippet, countryHint: "FR", matchedQueries: queries }, "LinkedIn");
  const twice = lead("Ana", ['"Ingénieur DevOps" Lyon', '"DevOps Engineer" Lyon']);
  const once = lead("Ben", ["Ingénieur DevOps Kubernetes"]);
  const exactOnce = lead("Eve", ['"Ingénieur DevOps" Villeurbanne']);
  const recruiter = lead("Cal", ['"Ingénieur DevOps" Lyon', '"DevOps Engineer" Lyon'], "Chargée de recrutement IT chez Mantu");
  assert.equal(twice.title, "");
  const result = mapWebSearchCandidates([twice, once, recruiter, exactOnce], c, "q", "LinkedIn", []);
  assert.deepEqual(result.accepted.map((x) => x.name).sort(), ["Ana Fixture", "Eve Fixture"]);
  assert.match(result.accepted.find((x) => x.name === "Ana Fixture")!.recentActivity, /^Role to verify: .* came back from 2 searches for the role/);
  assert.match(result.accepted.find((x) => x.name === "Eve Fixture")!.recentActivity, /came back from a search for the role \("Ingénieur DevOps" Villeurbanne\)/);
  const reasons = Object.fromEntries(result.skipped.map((x) => [x.name, x.reason]));
  assert.equal(reasons["Ben Fixture"], "No headline to check against the role");
  assert.ok(reasons["Cal Fixture"]);
  // A cited experience line passes on its own.
  const cited = lead("Dee", ['"Ingénieur DevOps" Lyon'], "Ingénieur DevOps chez Mantu · Lyon, Auvergne-Rhône-Alpes, France");
  assert.deepEqual(mapWebSearchCandidates([cited], c, "q", "LinkedIn", []).accepted.map((x) => x.name), ["Dee Fixture"]);
});

test("result text: markdown and the signed-in banner go, LinkedIn place phrases are read", () => {
  assert.equal(cleanSnippet("Welcome back **Ingénieur DevOps** \\| Cloud"), "Ingénieur DevOps | Cloud");
  assert.equal(placeInText("DevOps Engineer Greater Lyon Area Contact Info Experience Worldline"), "Greater Lyon Area");
  assert.equal(placeInText("Ingénieur DevOps · Lyon et périphérie · 500 relations"), "Lyon et périphérie");
  assert.equal(placeInText("Experience: Acme · Brindas, Auvergne-Rhône-Alpes, France · 300 connections"), "Brindas, Auvergne-Rhône-Alpes, France");
  assert.equal(placeInText("Python and Spark"), "");
  const lead = extractLead({ url: "https://www.linkedin.com/in/u-x", title: "Ugo X - Worldline | LinkedIn", snippet: "Welcome back DevOps Engineer Greater Lyon Area Contact Info Experience Worldline" }, "LinkedIn");
  assert.equal(lead.location, "Greater Lyon Area");
});

test("the plan sweeps the towns of the area", () => {
  const plan = linkedInSearchPlan({ reviewedQuery: "x Data", jd: { ...jd, location: "Lyon" }, budget: 30 });
  for (const town of ["Villeurbanne", "Écully"]) assert.ok(plan.searches.some((q) => q.endsWith(` ${town}`)), town);
  assert.ok(!plan.searches.some((q) => / Grenoble$/.test(q)));
});

test("place reading stays linear on hostile result text (no catastrophic backtracking)", () => {
  const hostile = [
    "Abc" + "-Def".repeat(60) + " end",
    "Kubernetes" + "-Docker-Terraform".repeat(40) + ", x",
    "Lyon" + " Et".repeat(200) + " périph",
    ("Aaaa Bbbb ".repeat(50)) + ", " + "Cccc-".repeat(80) + "x",
  ];
  for (const text of hostile) {
    const t0 = Date.now();
    placeInText(text);
    extractLead({ url: "https://www.linkedin.com/in/x-y", title: `X Y - ${text.slice(0, 300)} | LinkedIn`, snippet: text }, "LinkedIn");
    assert.ok(Date.now() - t0 < 200, `slow on: ${text.slice(0, 40)}`);
  }
  assert.equal(placeInText("Saint-Priest, Auvergne-Rhône-Alpes, France · 500 relations"), "Saint-Priest, Auvergne-Rhône-Alpes, France");
  assert.equal(placeInText("Boulogne-Billancourt, Île-de-France, France"), "Boulogne-Billancourt, Île-de-France, France");
});

test("left-out people keep a safe profile link, duplicates and unsafe links are not listed", async () => {
  const { excludedProfilesOf } = await import("../src/lib/sourcing/unified-contract");
  const list = excludedProfilesOf([
    { name: "Ana", reason: "No headline to check against the role", url: "https://www.linkedin.com/in/ana-x" },
    { name: "Ben", reason: "Duplicate LinkedIn", url: "https://www.linkedin.com/in/ben-x" },
    { name: "Cal", reason: "Based in Berlin", url: "javascript:alert(1)" },
    { name: "Dee", reason: "Not a LinkedIn profile URL" },
  ]);
  assert.deepEqual(list, [{ name: "Ana", url: "https://www.linkedin.com/in/ana-x", reason: "No headline to check against the role" }]);
});

test("styled-letter headlines never leave half a character (Postgres refuses it)", async () => {
  const { clip, wellFormed } = await import("../src/lib/utils");
  const styled = "𝐃𝐞𝐯𝐎𝐩𝐬";
  assert.equal(clip(styled, 3), "𝐃");
  assert.equal(wellFormed("ab\uD835"), "ab");
  assert.equal(wellFormed("\uDC03x"), "x");
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  for (let pad = 0; pad < 4; pad++) {
    // The old 300-character cut lands in the middle of "𝐃" for pad 0.
    const snippet = "Data Engineer " + "a".repeat(285 + pad) + styled.repeat(3);
    const lead = extractLead({ url: "https://www.linkedin.com/in/s-x", title: `Sam X - ${styled} ${"𝐋".repeat(120)} | LinkedIn`, snippet }, "LinkedIn");
    const [cand] = mapWebSearchCandidates([lead], { ...campaign, jobAnalysis: { ...jd, location: "" } }, "q", "LinkedIn", []).accepted;
    const strings: string[] = [];
    const walk = (v: unknown): void => {
      if (typeof v === "string") strings.push(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk([lead, cand ?? null]);
    assert.ok(cand, `pad ${pad}: the profile is kept`);
    assert.ok(strings.every((x) => !lone.test(x)), `pad ${pad}`);
  }
});

test("experience searches replace company searches and always run", () => {
  const devops: JobAnalysis = { ...jd, title: "Ingénieur DevOps Senior (H/F)", location: "Lyon", requiredSkills: ["Kubernetes"], titleVariants: ["DevOps Engineer"] };
  devops.titleVariants = ["DevOps Engineer", "Ingénieur Cloud"];
  devops.minYearsExperience = 10;
  const plan = linkedInSearchPlan({ reviewedQuery: '"Ingénieur DevOps" Lyon', jd: devops, budget: 12, offset: 3 });
  // In the brief's language only: "as a DevOps Engineer" Lyon brought people
  // abroad (live run, shift 477). The stated years come from the brief's minimum.
  assert.deepEqual(plan.searches.slice(1, 5), [
    `"en tant qu'ingénieur DevOps" Lyon`, `"10 ans" "ingénieur DevOps" Lyon`, `"en tant qu'ingénieur Cloud" Lyon`, `"ans d'expérience" "ingénieur DevOps" Lyon`,
  ]);
  // A small budget keeps the first two and room for a rotating variant.
  const small = linkedInSearchPlan({ reviewedQuery: '"Ingénieur DevOps" Lyon', jd: devops, budget: 8, offset: 3 });
  assert.deepEqual(small.searches.slice(1, 3), [`"en tant qu'ingénieur DevOps" Lyon`, `"10 ans" "ingénieur DevOps" Lyon`]);
  assert.equal(small.searches.length, 1 + 5);
  assert.deepEqual(seniorityQueries("Data Engineer", "Paris", 5), ['"5 years" "Data Engineer" Paris', '"years of experience" "Data Engineer" Paris']);
  assert.deepEqual(seniorityQueries("Ingénieur DevOps", "", 1), [`"ans d'expérience" "ingénieur DevOps"`]);
  assert.ok(!plan.searches.some((q) => q.includes('"as a ')));
  for (const q of [...plan.searches, ...plan.jobSeekerSearches]) assert.ok(validateSourcingQuery("LinkedIn", q, { ...campaign, jobAnalysis: devops }).ok, q);
  assert.deepEqual(experienceQueries(["Chef de projet"], "Paris"), [`"en tant que chef de projet" Paris`]);
  assert.deepEqual(experienceQueries(["Architect", "Ingénieur Data", "Data Architect"], ""), ['"as an Architect"', '"as a Data Architect"']);
});

test("past jobs on the page: a \"Name - Company\" page is confirmed, a past role is said, an intern is left out", () => {
  const devops: JobAnalysis = { ...jd, title: "Ingénieur DevOps Senior (H/F)", location: "Lyon", requiredSkills: ["Kubernetes", "Terraform"],
    titleVariants: ["DevOps Engineer"], minYearsExperience: 10 };
  const c = { ...campaign, jobAnalysis: devops };
  const lead = (slug: string, title: string, snippet: string) =>
    extractLead({ url: `https://fr.linkedin.com/in/${slug}`, title: `${title} | LinkedIn`, snippet, countryHint: "FR", matchedQueries: ['"Ingénieur DevOps" Lyon'] }, "LinkedIn");
  // The owner's page in run 9: no headline, a post in his own words.
  const owner = lead("owner-x", "Mika X - Mantu", "Après plus de 10 ans en tant qu'ingénieur DevOps en France, je réfléchis beaucoup à une expatriation en Asie .");
  // "Name - Company" with the experience list quoted.
  const current = lead("ana-x", "Ana X - Mantu", "Experience: Mantu Graphic Ingénieur DevOps Mantu Jan 2020 - Present 4 years 11 months Lyon · Capgemini Graphic Administrateur systèmes Capgemini Sep 2012 - Dec 2019 7 years 4 months Villeurbanne");
  // Now a manager, a DevOps engineer for seven years before.
  const past = lead("ben-x", "Ben X - Engineering Manager - Acme", "Acme Graphic Engineering Manager Acme Jan 2023 - Present 1 year 11 months Lyon · Capgemini Graphic Ingénieur DevOps Capgemini Jan 2016 - Dec 2022 7 years Lyon");
  const intern = lead("cal-x", "Cal X - Acme", "Acme Graphic Alternant DevOps Acme Sep 2025 - Present 1 year 3 months Lyon");
  const result = mapWebSearchCandidates([owner, current, past, intern], c, "q", "LinkedIn", []);
  const byName = Object.fromEntries(result.accepted.map((x) => [x.name, x]));
  assert.deepEqual(Object.keys(byName).sort(), ["Ana X", "Ben X", "Mika X"]);
  assert.equal(Object.fromEntries(result.skipped.map((x) => [x.name, x.reason]))["Cal X"], "Student or intern profile");

  const ana = byName["Ana X"]!;
  assert.equal(ana.currentTitle, "Ingénieur DevOps");
  assert.equal(ana.currentCompany, "Mantu");
  assert.equal(ana.location, "Lyon (current job)");
  assert.ok(!ana.recentActivity.startsWith("Role to verify"));
  assert.deepEqual(ana.experience, [
    "Ingénieur DevOps · Mantu · Jan 2020 – Present (4 yrs 11 mos) · Lyon",
    "Administrateur systèmes · Capgemini · Sep 2012 – Dec 2019 (7 yrs 4 mos) · Villeurbanne",
  ]);
  assert.deepEqual(ana.experienceShown, { years: 12.2, inRole: 4.9 });
  const anaExperience = ana.matchBreakdown.find((b) => b.key === "experience")!;
  assert.equal(anaExperience.score, 94);
  assert.match(anaExperience.rationale, /At least 12.2 yrs of experience on the public profile, 4.9 in the role: meets the 10-yr minimum/);

  const ben = byName["Ben X"]!;
  assert.match(ben.recentActivity, /^Past role: Ingénieur DevOps · Capgemini · Jan 2016 – Dec 2022 \(7 yrs\) · Lyon; the headline now reads "Engineering Manager"\./);
  assert.equal(ben.experience![0], "Ingénieur DevOps · Capgemini · Jan 2016 – Dec 2022 (7 yrs) · Lyon");

  const mika = byName["Mika X"]!;
  assert.ok(!mika.recentActivity.startsWith("Role to verify"), "his own words show the role");
  assert.deepEqual(mika.experienceShown, { years: 10, inRole: 10 });
  assert.match(mika.experience!.at(-1)!, /^In their words: "10 ans en tant qu'ingénieur DevOps/);
  assert.equal(mika.matchBreakdown.find((b) => b.key === "experience")!.score, 94);
});

test("the page's structured data gives employer and place, and is not shown as text", () => {
  // Saved by the live run of shift 477 (name changed).
  const snippet = 'Skilled DevOps Engineer with 5+ years of hands-on experience supporting, automating with… · Experience: Groupe SNCF · Education: Polytech Tours · ... {"name":"Yan X","sameAs":"https://fr.linkedin.com/in/yan-x","worksFor":[{"name":"Groupe SNCF","location":"Greater Lyon Area"},{"na';
  assert.deepEqual(structuredProfile(snippet), { employer: "Groupe SNCF", employerPlace: "Greater Lyon Area" });
  const lead = extractLead({ url: "https://www.linkedin.com/in/yan-x", title: "Yan X - Groupe SNCF | LinkedIn", snippet }, "LinkedIn");
  assert.equal(lead.location, "Greater Lyon Area (current job)");
  assert.equal(lead.snippet, "Skilled DevOps Engineer with 5+ years of hands-on experience supporting, automating with… · Experience: Groupe SNCF · Education: Polytech Tours");
  assert.deepEqual(lead.yearsClaims?.map((c) => [c.years, c.experience]), [[5, true]]);
  const fields = structuredProfile('{"@type":"Person","jobTitle":["Ingénieur DevOps","SRE"],"address":{"@type":"PostalAddress","addressLocality":"Villeurbanne"}}');
  assert.deepEqual(fields, { jobTitle: "Ingénieur DevOps", locality: "Villeurbanne" });
  const bare = extractLead({ url: "https://www.linkedin.com/in/zoe-x", title: "Zoe X - Acme | LinkedIn", snippet: '{"jobTitle":["Ingénieur DevOps"],"address":{"addressLocality":"Villeurbanne"}}' }, "LinkedIn");
  assert.deepEqual([bare.title, bare.location, bare.snippet], ["Ingénieur DevOps", "Villeurbanne", ""]);
});

test("re-found profiles fill their blanks; a confirmed result promotes a profile to verify", async () => {
  const { refreshKnownProfiles } = await import("../src/lib/sourcing/candidate-mappers");
  const devops: JobAnalysis = { ...jd, title: "Ingénieur DevOps", location: "Lyon", requiredSkills: ["Kubernetes"] };
  const c = { ...campaign, jobAnalysis: devops };
  const first = mapWebSearchCandidates([extractLead({ url: "https://www.linkedin.com/in/ana-x", title: "Ana X - Mantu | LinkedIn", snippet: "", countryHint: "FR",
    matchedQueries: ['"Ingénieur DevOps" Lyon'] }, "LinkedIn")], c, "q", "LinkedIn", []).accepted;
  assert.equal(first.length, 1);
  assert.equal(first[0]!.location, "France (LinkedIn page)");
  assert.ok(first[0]!.recentActivity.startsWith("Role to verify"));
  const again = extractLead({ url: "https://www.linkedin.com/in/ana-x", title: "Ana X - Ingénieur DevOps - Mantu | LinkedIn",
    snippet: "Ingénieur DevOps chez Mantu · Lyon, Auvergne-Rhône-Alpes, France" }, "LinkedIn");
  const [updated] = refreshKnownProfiles(first, [again], c);
  assert.equal(updated!.currentTitle, "Ingénieur DevOps");
  assert.equal(updated!.location, "France (LinkedIn page)", "a known place is never overwritten");
  assert.ok(!updated!.recentActivity.startsWith("Role to verify"));
  assert.deepEqual(refreshKnownProfiles(first, [], c), []);
  // A record with no place gets the country of the LinkedIn page found again.
  const blank = { ...first[0]!, location: "" };
  const [withCountry] = refreshKnownProfiles([blank], [{ ...again, countryHint: "FR", location: undefined }], c);
  assert.equal(withCountry!.location, "France (LinkedIn page)");
});

test("the sidebar of other people's cards is not this person's text", () => {
  const lead = extractLead({ url: "https://www.linkedin.com/in/s-x", title: "Sam X - Acme | LinkedIn",
    snippet: "Sylvain B Expert Technique / Ingénieur DevOps Bron Connect · Patrick H Agent de support technique chez Groupe ADP Greater Paris Connect · " }, "LinkedIn");
  assert.equal(lead.snippet, "");
  assert.equal(lead.title, "");
  const mixed = extractLead({ url: "https://www.linkedin.com/in/r-x", title: "Rae X - Acme | LinkedIn",
    snippet: "Ingénieur DevOps chez Acme · Lyon, Auvergne-Rhône-Alpes, France · Jane D Ingénieure Cloud Bron Connect · John R Dev Connect" }, "LinkedIn");
  assert.equal(mixed.snippet, "Ingénieur DevOps chez Acme · Lyon, Auvergne-Rhône-Alpes, France");
  const about = extractLead({ url: "https://www.linkedin.com/in/t-x", title: "Tom X - Acme | LinkedIn", snippet: "About Ingénieur DevOps / SRE avec plus de 20 ans d'expérience" }, "LinkedIn");
  assert.equal(about.title, "");
  const cut = extractLead({ url: "https://www.linkedin.com/in/u-x", title: "Uma X - Acme | LinkedIn", snippet: "…consultant DevOps En anglais ça se traduit par build engineer" }, "LinkedIn");
  assert.equal(cut.title, "");
});
