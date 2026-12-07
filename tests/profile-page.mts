// "Add to ARIA" from the extension: a signed-in LinkedIn profile page read
// back from its visible lines, and the person added to (or completed in) a
// campaign. Synthetic people only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSeedState } from "../src/lib/seed";
import { clipProfileIntoState, jobsFromLines, pageLines, readProfilePage } from "../src/lib/sourcing/profile-page";
import { cleanLines, profilePageUrl } from "../extensions/linkedin-bridge/profile-page.js";
import type { JobAnalysis, WorkspaceState } from "../src/lib/types";

const NOW = new Date("2025-02-10T00:00:00Z");

// The lines the extension sends for an English signed-in page: the top card
// as drawn, then the aria-hidden spans (headings included), text repeated
// for screen readers, buttons.
const PAGE = [
  "Mika Fixture", "Mika Fixture", "He/Him", "Ingénieur DevOps chez Acme Conseil",
  "Lyon, Auvergne-Rhône-Alpes, France · Contact info", "Acme Conseil", "Isitech", "1,024 followers", "500+ connections", "Message", "More",
  "About", "About", "Why join the navy if you can be a pirate?",
  "Après plus de 10 ans en tant qu'ingénieur DevOps en France, je pilote des plateformes Kubernetes et Terraform.",
  "Activity", "1,024 followers", "Mika Fixture reposted this", "Show all posts",
  "Experience",
  "Acme Conseil", "Full-time · 2 yrs 4 mos", "Lyon, Auvergne-Rhône-Alpes, France",
  "Ingénieur DevOps Senior", "Jan 2023 - Present · 2 yrs 2 mos", "Lyon, Auvergne-Rhône-Alpes, France · Hybrid", "Kubernetes, Terraform and GitLab CI for client platforms.",
  "Ingénieur DevOps", "Oct 2022 - Dec 2022 · 3 mos",
  "Administrateur systèmes Linux", "Beta Industries · Full-time", "Sep 2016 - Sep 2022 · 6 yrs 1 mo", "Moirans, Auvergne-Rhône-Alpes, France",
  "Technicien support", "Gamma · Apprenticeship", "Sep 2014 - Aug 2016 · 2 yrs",
  "Show all 5 experiences",
  "Education", "Isitech", "Master, Informatique", "2014 - 2016",
  "Skills", "Kubernetes", "Terraform", "Docker",
  "Languages", "French", "Italian",
];

test("the extension's lines: no repeat, no button, a profile address only", () => {
  assert.deepEqual(cleanLines(["a", " a ", "", "b", 3, "b  c"]), ["a", "b", "b c"]);
  assert.equal(profilePageUrl("https://www.linkedin.com/in/mika-fixture/?miniProfileUrn=x"), "https://www.linkedin.com/in/mika-fixture");
  assert.equal(profilePageUrl("https://fr.linkedin.com/in/mika-fixture"), "https://www.linkedin.com/in/mika-fixture");
  assert.equal(profilePageUrl("https://www.linkedin.com/feed/"), null);
  assert.equal(profilePageUrl("https://linkedin.com.evil.test/in/x-y-z"), null);
  assert.equal(profilePageUrl("http://www.linkedin.com/in/mika-fixture"), null);
  const lines = pageLines(PAGE);
  assert.equal(lines.filter((l) => l === "Mika Fixture").length, 1);
  for (const noise of ["He/Him", "Message", "More", "Show all posts", "Show all 5 experiences"]) assert.ok(!lines.includes(noise), noise);
});

test("a signed-in page gives the headline, the place and every job with its dates", () => {
  const profile = readProfilePage({ url: "https://www.linkedin.com/in/mika-fixture", name: "Mika Fixture", lines: PAGE }, NOW);
  assert.equal(profile.name, "Mika Fixture");
  assert.equal(profile.headline, "Ingénieur DevOps chez Acme Conseil");
  assert.equal(profile.location, "Lyon, Auvergne-Rhône-Alpes, France");
  assert.deepEqual(profile.jobs.map((j) => [j.title, j.company ?? "", j.current, j.months, j.place ?? ""]), [
    ["Ingénieur DevOps Senior", "Acme Conseil", true, 26, "Lyon, Auvergne-Rhône-Alpes, France"],
    ["Ingénieur DevOps", "Acme Conseil", false, 3, ""],
    ["Administrateur systèmes Linux", "Beta Industries", false, 73, "Moirans, Auvergne-Rhône-Alpes, France"],
    ["Technicien support", "Gamma", false, 24, ""],
  ]);
  assert.deepEqual(profile.yearsClaims.map((c) => c.years), [10]);
});

test("the French page: grouped jobs and a single one", () => {
  const jobs = jobsFromLines([
    "Ingénieur DevOps", "Mantu · CDI", "janv. 2020 - aujourd’hui · 5 ans 1 mois", "Lyon, Auvergne-Rhône-Alpes, France · Hybride",
    "Trixell", "Temps plein · 3 ans 4 mois", "Ingénieur système", "sept. 2016 - déc. 2019 · 3 ans 4 mois", "Moirans, Auvergne-Rhône-Alpes, France",
  ], NOW);
  assert.deepEqual(jobs.map((j) => [j.title, j.company, j.from, j.to, j.months]), [
    ["Ingénieur DevOps", "Mantu", "janv. 2020", "Present", 61],
    ["Ingénieur système", "Trixell", "sept. 2016", "déc. 2019", 40],
  ]);
  // A job printed without its kind of contract: title, then employer.
  assert.deepEqual(jobsFromLines(["Data Engineer", "Acme", "Mar 2019 - Jun 2021 · 2 yrs 4 mos"], NOW).map((j) => [j.title, j.company]), [["Data Engineer", "Acme"]]);
});

function devopsState(): { state: WorkspaceState; campaignId: string } {
  const state = structuredClone(buildSeedState());
  const campaign = state.campaigns[0]!;
  campaign.status = "Sourcing";
  const jd: JobAnalysis = {
    ...campaign.jobAnalysis, title: "Ingénieur DevOps Senior (H/F)", location: "Lyon", locationType: "Hybrid", regions: [],
    requiredSkills: ["Kubernetes", "Terraform", "Docker"], niceToHaveSkills: ["GitLab CI"], minYearsExperience: 10, maxYearsExperience: null,
  };
  campaign.jobAnalysis = jd;
  return { state, campaignId: campaign.id };
}

const page = { url: "https://www.linkedin.com/in/mika-fixture", name: "Mika Fixture", title: "Mika Fixture | LinkedIn", lines: PAGE };

test("adding the open profile: scored on the brief, with its work history and the legal basis chosen", () => {
  const { state, campaignId } = devopsState();
  const before = state.candidates.length;
  const result = clipProfileIntoState(state, { campaignId, page, lawfulBasis: "legitimate_interest", now: NOW });
  assert.equal(result.outcome.status, "added");
  const next = result.state!;
  assert.equal(next.candidates.length, before + 1);
  const added = next.candidates[0]!;
  assert.equal(added.name, "Mika Fixture");
  assert.equal(added.campaignId, campaignId);
  assert.equal(added.linkedinUrl, "https://www.linkedin.com/in/mika-fixture");
  assert.equal(added.currentTitle, "Ingénieur DevOps chez Acme Conseil");
  assert.equal(added.currentCompany, "Acme Conseil");
  assert.equal(added.location, "Lyon, Auvergne-Rhône-Alpes, France");
  assert.equal(added.provenance, "manual");
  assert.equal(added.lawfulBasis, "legitimate_interest");
  assert.equal(added.lawfulBasisSource, "operator_selection");
  assert.deepEqual(added.techStack.sort(), ["Docker", "GitLab CI", "Kubernetes", "Terraform"]);
  assert.equal(added.experience![0], "Ingénieur DevOps Senior · Acme Conseil · Jan 2023 – Present (2 yrs 2 mos) · Lyon, Auvergne-Rhône-Alpes, France");
  assert.equal(added.experienceShown!.inRole, 10, "his own words: 10 years in the role");
  assert.ok(added.experienceShown!.years >= 10);
  assert.equal(added.matchBreakdown.find((b) => b.key === "experience")!.score, 94);
  assert.equal(added.matchBreakdown.find((b) => b.key === "location")!.score, 94, "Lyon, in the search area");
  assert.match(next.activities[0]!.title, /^Added Mika Fixture from LinkedIn$/);
  assert.equal(next.campaigns.find((c) => c.id === campaignId)!.activities[0]!.linkedEntityId, added.id);
});

test("a profile already in the campaign is completed (a role to verify becomes checked); one in another campaign is not added twice", () => {
  const { state, campaignId } = devopsState();
  const first = clipProfileIntoState(state, { campaignId, page, lawfulBasis: "consent", now: NOW }).state!;
  const known = first.candidates[0]!;
  const stale = { ...first, candidates: first.candidates.map((c) => (c.id === known.id
    ? { ...c, currentTitle: "", experience: undefined, experienceShown: undefined, recentActivity: "Role to verify: the result does not show the job." } : c)) };
  const again = clipProfileIntoState(stale, { campaignId, page, lawfulBasis: "consent", now: NOW });
  assert.equal(again.outcome.status, "updated");
  const updated = again.state!.candidates.find((c) => c.id === known.id)!;
  assert.equal(again.state!.candidates.length, first.candidates.length);
  assert.equal(updated.currentTitle, "Ingénieur DevOps chez Acme Conseil");
  assert.equal(updated.experience!.length, 5);
  assert.match(updated.recentActivity, /^Profile read on LinkedIn in the recruiter's browser on 2025-02-10/);

  const other = { ...first, campaigns: [...first.campaigns, { ...first.campaigns[0]!, id: "camp-other" }] };
  const elsewhere = clipProfileIntoState(other, { campaignId: "camp-other", page, lawfulBasis: "consent", now: NOW });
  assert.equal(elsewhere.outcome.status, "elsewhere");
  assert.equal(elsewhere.state, null);
});

test("a closed or unknown campaign and a page without a profile are refused", () => {
  const { state, campaignId } = devopsState();
  state.campaigns[0]!.status = "Filled";
  assert.deepEqual(clipProfileIntoState(state, { campaignId, page, lawfulBasis: "consent", now: NOW }).outcome,
    { status: "refused", reason: "The campaign is filled: candidates cannot be added." });
  assert.equal(clipProfileIntoState(state, { campaignId: "nope", page, lawfulBasis: "consent", now: NOW }).outcome.status, "refused");
  const open = devopsState();
  const empty = clipProfileIntoState(open.state, { campaignId: open.campaignId, page: { url: page.url, lines: [] }, lawfulBasis: "consent", now: NOW });
  assert.deepEqual(empty, { state: null, outcome: { status: "refused", reason: "No LinkedIn profile could be read on this page." } });
});

test("the add route is the extension's, checks erasures, and never queues a LinkedIn write", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync("src/app/api/linkedin/bridge/clip/route.ts", "utf8");
  assert.match(source, /requireBridgeExtension\(req, "clip"/);
  // Erased people: the database trigger refuses the save (errcode 23514);
  // the lookup function is not callable by the service role.
  assert.match(source, /isErasureRefusal\(error\)/);
  assert.doesNotMatch(source, /svc\.rpc\("candidate_erasure_tombstone_exists"/);
  const { isErasureRefusal, WorkspaceSaveError } = await import("../src/lib/agents/server/workspace-errors");
  assert.equal(isErasureRefusal(new WorkspaceSaveError("23514", "candidate erasure tombstone blocks identifier reimport")), true);
  assert.equal(isErasureRefusal(new WorkspaceSaveError("23514", "another check")), false);
  assert.equal(isErasureRefusal(new Error("Workspace could not be saved.")), false);
  assert.match(source, /canonicalLinkedInProfileUrl\(body\.page\.url\)/);
  assert.doesNotMatch(source, /linkedin_bridge_outbox|linkedin_bridge_contacts|requireBridgeUser/);
  const background = readFileSync("extensions/linkedin-bridge/background.js", "utf8");
  // Only the popup asks for a clip, and only the open tab is read: no LinkedIn request.
  assert.match(background, /case "clip-add":\n\s+if \(fromTab\) return \{ ok: false \};/);
  assert.match(background, /func: readOpenProfilePage/);
});

test("\"Show all experiences\": the profile page says how many jobs it hides, the details page completes the history", () => {
  const { state, campaignId } = devopsState();
  const lines = [...PAGE];
  lines.splice(lines.indexOf("Show all 5 experiences"), 1, "Show all 6 experiences");
  const first = clipProfileIntoState(state, { campaignId, page: { ...page, lines }, lawfulBasis: "consent", now: NOW });
  assert.equal(first.outcome.status, "added");
  assert.match((first.outcome as { note?: string }).note ?? "", /shows 4 of 6 jobs: open "Show all experiences"/);
  const known = first.state!.candidates[0]!;
  // The details page: a heading, then every job; no top card, no about text.
  const details = {
    url: page.url, section: "experience" as const, title: "(2) Experience | Mika Fixture | LinkedIn", name: "",
    lines: ["Experience", ...PAGE.slice(PAGE.indexOf("Experience") + 1, PAGE.indexOf("Show all 5 experiences")),
      "Ingénieur réseau", "Delta · Full-time", "Jan 2012 - Aug 2014 · 2 yrs 8 mos", "Grenoble, Auvergne-Rhône-Alpes, France",
      "Stagiaire", "Delta · Internship", "Jan 2011 - Jun 2011 · 6 mos"],
  };
  assert.equal(readProfilePage(details, NOW).name, "Mika Fixture");
  assert.equal(readProfilePage(details, NOW).jobs.length, 6);
  const again = clipProfileIntoState(first.state!, { campaignId, page: details, lawfulBasis: "consent", now: NOW });
  assert.equal(again.outcome.status, "updated");
  const updated = again.state!.candidates.find((c) => c.id === known.id)!;
  assert.equal(updated.experience!.filter((l) => !l.startsWith("In their words")).length, 6);
  assert.ok(updated.experience!.some((l) => l.startsWith("In their words:")), "the about text read earlier stays");
  assert.equal(updated.experienceShown!.inRole, 10);
  assert.equal(updated.location, known.location, "a page without a place keeps the known one");
  assert.equal(updated.currentTitle, known.currentTitle);
});

test("a page drawn without LinkedIn's usual markup still gives its jobs; the read is summarised without content", () => {
  // The whole page as drawn: no section names, the visible text glued to
  // the screen-reader copy.
  const drawn = [
    "Tony Fixture", "Ingénieur Cloud chez Beta", "Montréal, Québec, Canada · Coordonnées",
    "Ingénieur CloudIngénieur Cloud", "Beta · CDI", "janv. 2021 - aujourd’hui · 4 ans 2 mois",
    "Administrateur systèmes", "Gamma · CDI", "sept. 2015 - déc. 2020 · 5 ans 4 mois",
    "Isitech", "Master, Informatique", "2013 - 2015",
  ];
  const profile = readProfilePage({ url: "https://www.linkedin.com/in/tony-fixture", name: "Tony Fixture", lines: drawn }, NOW);
  assert.equal(profile.headline, "Ingénieur Cloud chez Beta");
  assert.equal(profile.location, "Montréal, Québec, Canada");
  assert.deepEqual(profile.jobs.map((j) => [j.title, j.company]), [["Ingénieur Cloud", "Beta"], ["Administrateur systèmes", "Gamma"]]);
  assert.equal(profile.complete, true);
  assert.deepEqual(profile.read, { lines: 12, sections: [], jobs: 2, headline: true, place: true });
  // The page of PAGE says it hides jobs: not complete.
  const partial = readProfilePage({ ...page, lines: PAGE.map((l) => (l === "Show all 5 experiences" ? "Show all 9 experiences" : l)) }, NOW);
  assert.equal(partial.complete, false);
  // "Show all 4 experiences" and the 4 jobs read: complete.
  assert.equal(readProfilePage({ ...page, lines: PAGE.map((l) => (l === "Show all 5 experiences" ? "Show all 4 experiences" : l)) }, NOW).complete, true);
  assert.deepEqual(partial.read.sections.sort(), ["about", "activity", "education", "experience", "other", "skills"]);
});

test("a full work history read in the browser is marked complete, so the score uses it below the minimum too", () => {
  const { state, campaignId } = devopsState();
  const all = { ...page, lines: PAGE.filter((l) => l !== "Show all 5 experiences") };
  const added = clipProfileIntoState(state, { campaignId, page: all, lawfulBasis: "consent", now: NOW }).state!.candidates[0]!;
  assert.equal(added.experienceShown!.complete, true, "no \"Show all\" link: every job is on the page");
  const partial = clipProfileIntoState(devopsState().state, { campaignId, page, lawfulBasis: "consent", now: NOW }).state!.candidates[0]!;
  assert.equal(partial.experienceShown!.complete, undefined, "\"Show all 5 experiences\": part of the history");
  assert.equal(added.matchBreakdown.find((b) => b.key === "role")!.score, 95);
  assert.ok(added.matchScore >= 80, `score ${added.matchScore}`);
});

test("the profile photo is kept when LinkedIn's image server serves it, dropped otherwise", () => {
  const { state, campaignId } = devopsState();
  const photo = "https://media.licdn.com/dms/image/v2/D4E03AQ/profile-displayphoto-shrink_400_400/0/1?e=1&v=beta&t=x";
  const added = clipProfileIntoState(state, { campaignId, page: { ...page, photo }, lawfulBasis: "consent", now: NOW }).state!.candidates[0]!;
  assert.equal(added.avatarUrl, photo);
  const other = clipProfileIntoState(devopsState().state, { campaignId, page: { ...page, photo: "https://evil.test/x.jpg" }, lawfulBasis: "consent", now: NOW }).state!.candidates[0]!;
  assert.equal(other.avatarUrl, undefined);
});

test("real pages read in a background tab: no Experience card means no job, never the About text's dates", () => {
  // Shape of a live read (shift 477): sections found, the Experience card not drawn.
  const lines = ["Sam Fixture", "Ingénieur Cloud DevOps/SysOps", "Lyon, Auvergne-Rhône-Alpes, France",
    "About", "Je suis actuellement en recherche d'un premier CDI au poste d'Administrateur Systèmes", "🎯 Mon expertise & compétences clés", "2023 – 2025 · 1 an 2 mois",
    "Activity", "Sam Fixture a republié ceci", "Skills", "Linux"];
  const profile = readProfilePage({ url: "https://www.linkedin.com/in/sam-fixture", name: "Sam Fixture", lines }, NOW);
  assert.deepEqual(profile.jobs, []);
  assert.equal(profile.read.jobs, 0);
  assert.equal(profile.headline, "Ingénieur Cloud DevOps/SysOps");
  assert.deepEqual(jobsFromLines([`${"Une phrase de description bien trop longue pour un intitulé ".repeat(3)}`, "Acme · CDI", "janv. 2020 - aujourd’hui · 5 ans"], NOW), []);
});
