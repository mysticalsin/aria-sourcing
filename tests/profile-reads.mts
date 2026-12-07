// Full profile reads after a scan (owner 2026-12-07): what is queued, when a
// read may go out, the pages the extension may open, and the routes' guards.
// Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildSeedState } from "../src/lib/seed";
import { READ_GAP_MS, READS_PER_SCAN, readPageUrl, readSlotOpen, readsForScan } from "../src/lib/linkedin-bridge/profile-reads";
import { clipProfileIntoState } from "../src/lib/sourcing/profile-page";
import { isReadablePage } from "../extensions/linkedin-bridge/profile-page.js";
import type { Candidate } from "../src/lib/types";

const seed = buildSeedState();
const base = seed.candidates[0]!;
const lead = (id: string, over: Partial<Candidate> = {}): Candidate => ({
  ...base, id, campaignId: "camp-1", sourcePlatform: "LinkedIn", sourceRunId: "job-1", linkedinUrl: `https://www.linkedin.com/in/${id}-x`,
  matchScore: 50, complianceFlags: { ...base.complianceFlags, anonymized: false }, ...over,
});

test("a scan queues its own LinkedIn profiles, best first; nothing else", () => {
  const candidates = [
    lead("low", { matchScore: 40 }), lead("high", { matchScore: 80 }),
    lead("other-run", { sourceRunId: "job-0" }), lead("other-campaign", { campaignId: "camp-2" }),
    lead("github", { sourcePlatform: "GitHub" }), lead("erased", { complianceFlags: { ...base.complianceFlags, anonymized: true } }),
    lead("no-url", { linkedinUrl: "" }),
  ];
  // Candidates carry the run's (job's) id: the provider run id alone found none.
  assert.deepEqual(readsForScan(candidates, "camp-1", ["provider-1"]), []);
  assert.deepEqual(readsForScan(candidates, "camp-1", ["job-1", "provider-1"]), [
    { candidateId: "high", publicId: "high-x" }, { candidateId: "low", publicId: "low-x" },
  ]);
  const many = Array.from({ length: 130 }, (_, i) => lead(`p${i}`));
  assert.equal(readsForScan(many, "camp-1", ["job-1"]).length, READS_PER_SCAN);
});

test("reads 10 s apart, under the daily profile-view cap shared with lookups", () => {
  assert.equal(READ_GAP_MS, 10_000, "owner: a minute a candidate is far too long");
  const now = Date.parse("2026-12-07T12:00:00Z");
  assert.equal(readSlotOpen({ now, lookupsToday: 0, readsToday: 0, dailyCap: 80, lastReadAt: null }), true);
  assert.equal(readSlotOpen({ now, lookupsToday: 0, readsToday: 0, dailyCap: 80, lastReadAt: now - READ_GAP_MS + 1000 }), false);
  assert.equal(readSlotOpen({ now, lookupsToday: 0, readsToday: 0, dailyCap: 80, lastReadAt: now - READ_GAP_MS }), true);
  assert.equal(readSlotOpen({ now, lookupsToday: 30, readsToday: 50, dailyCap: 80, lastReadAt: null }), false);
});

test("the extension opens only a profile page or its experience page, as ARIA builds them", () => {
  assert.equal(readPageUrl("jane-doe-1a", "profile"), "https://www.linkedin.com/in/jane-doe-1a/");
  assert.equal(readPageUrl("jane-doe-1a", "experience"), "https://www.linkedin.com/in/jane-doe-1a/details/experience/");
  assert.equal(isReadablePage(readPageUrl("jane-doe-1a", "profile")), true);
  assert.equal(isReadablePage(readPageUrl("jane-doe-1a", "experience")), true);
  for (const url of ["https://www.linkedin.com/feed/", "https://www.linkedin.com/in/jane/details/skills/", "https://www.linkedin.com/in/jane-doe/overlay/contact-info/",
    "https://evil.test/in/jane-doe/", "http://www.linkedin.com/in/jane-doe/", "https://www.linkedin.com/messaging/", 42]) {
    assert.equal(isReadablePage(url), false, String(url));
  }
});

test("a read after a scan completes the candidate, never adds one, and says it came from the scan", () => {
  const state = structuredClone(seed);
  const campaign = state.campaigns[0]!;
  campaign.status = "Sourcing";
  const known = { ...lead("mika"), campaignId: campaign.id, recentActivity: "Role to verify: the result does not show the job.", currentTitle: "" };
  state.candidates = [known, ...state.candidates];
  const page = { url: "https://www.linkedin.com/in/mika-x", name: "Mika X", lines: ["Mika X", "Ingénieur DevOps chez Acme", "Lyon, Auvergne-Rhône-Alpes, France",
    "Experience", "Ingénieur DevOps", "Acme · Full-time", "Jan 2020 - Present · 5 yrs 1 mo"] };
  const read = clipProfileIntoState(state, { campaignId: campaign.id, page, lawfulBasis: "legitimate_interest", onlyKnown: true, via: "scan", now: new Date("2025-02-10T00:00:00Z") });
  assert.equal(read.outcome.status, "updated");
  const updated = read.state!.candidates.find((c) => c.id === "mika")!;
  assert.equal(updated.currentTitle, "Ingénieur DevOps chez Acme");
  assert.match(updated.recentActivity, /^Profile read in full on LinkedIn on 2025-02-10, after the scan/);
  const stranger = clipProfileIntoState(state, { campaignId: campaign.id, page: { ...page, url: "https://www.linkedin.com/in/someone-else" },
    lawfulBasis: "legitimate_interest", onlyKnown: true, via: "scan" });
  assert.deepEqual(stranger, { state: null, outcome: { status: "refused", reason: "This person is no longer in the campaign." } });
});

test("guards: the extension's routes only, the person asked for, no LinkedIn write next to a read", () => {
  const result = readFileSync("src/app/api/linkedin/bridge/profile-read/route.ts", "utf8");
  assert.match(result, /requireBridgeExtension\(req, "profile-read"/);
  assert.match(result, /onlyKnown: true, via: "scan"/);
  assert.match(result, /sameId\(pageId, row\.public_id\)/, "a page of another person (a redirect, a sign-in wall) is not read into the candidate");
  assert.match(result, /\.eq\("account_id", account\.id\)/, "a read belongs to the pairing that claimed it");
  assert.doesNotMatch(result, /linkedin_bridge_outbox|requireBridgeUser/);
  const poll = readFileSync("src/app/api/linkedin/bridge/poll/route.ts", "utf8");
  assert.match(poll, /!tasks\.some\(\(t\) => t\.op === "send" \|\| t\.op === "invite"\)/);
  assert.match(poll, /dailyCap: policy\.dailyLookupCap, lookupsToday: lookedUp/);
  const source = readFileSync("src/lib/linkedin-bridge/scan-reads.ts", "utf8");
  assert.match(source, /s\.readFullProfiles && s\.providerRunId/);
  assert.match(source, /userId: job\.actor_id/, "the scanning user's own extension reads");
  assert.match(source, /readsForScan\(state\.candidates \?\? \[\], job\.campaign_id, \[job\.id, step\.providerRunId!\]\)/);
  assert.match(readFileSync("src/app/api/source/campaign/route.ts", "utf8"), /try \{ await queueScanReads\(saved\); \} catch/);
  const panel = readFileSync("src/components/run/campaign-sourcing-panel.tsx", "utf8");
  assert.match(panel, /fullReads\?\.paired && readFull \? \{ readFullProfiles: true \}/);
  const migration = readFileSync("supabase/migrations/0012_linkedin_bridge_profile_reads.sql", "utf8");
  assert.match(migration, /force row level security/);
  assert.match(migration, /revoke all on public\.linkedin_bridge_profile_reads from public, anon, authenticated, authenticator/);
  const background = readFileSync("extensions/linkedin-bridge/background.js", "utf8");
  assert.match(background, /if \(!read \|\| !isReadablePage\(read\.url\)\)/);
  // Chained while more wait, at the gap ARIA gives, bounded per cycle; no fixed settle wait.
  assert.match(background, /if \(!poll\.moreReads \|\| readsThisCycle >= MAX_READS_PER_CYCLE\) break;/);
  assert.match(background, /await sleep\(Math\.min\(60000, Math\.max\(1000, Number\(poll\.readGapMs\) \|\| 10000\)\)\)/);
  assert.doesNotMatch(background, /PAGE_SETTLE_MS/);
  assert.match(poll, /moreReads,\n\s+readGapMs: READ_GAP_MS,/);
});

test("\"Read this campaign's profiles in full\": a person's click queues the campaign's profiles not read yet", async () => {
  const { readsForCampaign } = await import("../src/lib/linkedin-bridge/profile-reads");
  const candidates = [lead("a", { matchScore: 70 }), lead("b", { matchScore: 90 }), lead("c", { sourceRunId: undefined }), lead("d", { campaignId: "camp-2" })];
  assert.deepEqual(readsForCampaign(candidates, "camp-1", new Set(["a"])).map((r) => r.candidateId), ["b", "c"]);
  const route = readFileSync("src/app/api/linkedin/profile-reads/route.ts", "utf8");
  // A signed-in person's same-origin click, for their own extension only.
  assert.match(route, /requireBridgeUser\(req, \{ mutation: true \}\)/);
  assert.match(route, /queueProfileReads\(svc, \{ workspaceId, userId, campaignId/);
});
