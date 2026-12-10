import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { buildSeedState } from "../src/lib/seed";
import { campaignSourcingBasis, orderedSteps, jobStatus, SourcePlanSchema, webSearchBudget, type CampaignSourcingJob } from "../src/lib/sourcing/unified-contract";
import type { UnifiedProviders, UnifiedRunRepository } from "../src/lib/sourcing/unified-run";
import { estimateCostUsd } from "../src/lib/ai/usage";
mock.module("server-only", { namedExports: {} });
const { advanceUnifiedRun } = await import("../src/lib/sourcing/unified-run");
const { canonicalLinkedInProfileUrl, providerErrorDetail, searchLinkedInWithClaude, webSearchAnthropicConfig } = await import("../src/lib/sourcing/claude-web-search");
const { clearWebSearchDiscovery } = await import("../src/lib/sourcing/provider-egress");

const state = buildSeedState();
const campaign = state.campaigns[0];
campaign.status = "Sourcing";
const skill = campaign.jobAnalysis.requiredSkills[0];
const clearance = () => {
  const cleared = clearWebSearchDiscovery({ query: skill }, campaign);
  assert.ok(cleared.ok);
  return cleared.clearance;
};
const allowed = (q: string) => !/young|graduate/i.test(q) && q.includes(skill);

function withFetch(responses: (Response | Error)[], run: (calls: { url: string; init: RequestInit }[]) => Promise<void>) {
  const realFetch = globalThis.fetch;
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    const next = responses.shift();
    if (!next || next instanceof Error) throw next ?? new Error("unexpected request");
    return next;
  };
  return run(calls).finally(() => { globalThis.fetch = realFetch; });
}
const reply = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("only public LinkedIn profile pages are accepted, in one canonical form", () => {
  assert.equal(canonicalLinkedInProfileUrl("https://fr.linkedin.com/in/jane-fixture?trk=public"), "https://www.linkedin.com/in/jane-fixture");
  assert.equal(canonicalLinkedInProfileUrl("https://www.linkedin.com/in/jane-fixture/en/"), "https://www.linkedin.com/in/jane-fixture");
  assert.equal(canonicalLinkedInProfileUrl("https://www.linkedin.com/company/acme"), null);
  assert.equal(canonicalLinkedInProfileUrl("https://linkedin.com.attacker.example/in/jane"), null);
  assert.equal(canonicalLinkedInProfileUrl("javascript:alert(1)"), null);
});

test("profiles come from search results, policy-failing searches are dropped and cited matches rank first", async () => {
  const first = reply({ stop_reason: "pause_turn", usage: { input_tokens: 1000, output_tokens: 100, server_tool_use: { web_search_requests: 2 } }, content: [
    { type: "server_tool_use", id: "s1", name: "web_search", input: { query: skill } },
    { type: "web_search_tool_result", tool_use_id: "s1", content: [
      { type: "web_search_result", url: "https://fr.linkedin.com/in/jane-fixture?trk=x", title: "Jane Fixture – Data Engineer – Acme | LinkedIn", encrypted_content: "e" },
      { type: "web_search_result", url: "https://www.linkedin.com/company/acme", title: "Acme | LinkedIn", encrypted_content: "e" },
      { type: "web_search_result", url: "https://www.linkedin.com/in/bob-fixture/", title: "Bob Fixture - Engineer | LinkedIn", encrypted_content: "e" },
    ] },
    { type: "server_tool_use", id: "s2", name: "web_search", input: { query: `young graduate ${skill}` } },
    { type: "web_search_tool_result", tool_use_id: "s2", content: [
      { type: "web_search_result", url: "https://www.linkedin.com/in/hidden-fixture", title: "Hidden Fixture | LinkedIn", encrypted_content: "e" },
    ] },
  ] });
  const second = reply({ stop_reason: "end_turn", usage: { input_tokens: 500, output_tokens: 50 }, content: [
    { type: "text", text: "Bob matches.", citations: [{ type: "web_search_result_location", url: "https://www.linkedin.com/in/bob-fixture", cited_text: `Bob builds ${skill} services`, encrypted_index: "i" }] },
    // A profile only named in prose, never returned by a search, must not appear.
    { type: "text", text: "Also https://www.linkedin.com/in/invented-fixture" },
  ] });
  await withFetch([first, second], async (calls) => {
    const outcome = await searchLinkedInWithClaude(clearance(), "fixture-key", { query: skill, limit: 6, role: campaign.jobAnalysis.title,
      location: "Paris", model: "claude-sonnet-5-5", queryAllowed: allowed });
    assert.ok(outcome.ok);
    assert.deepEqual(outcome.hits.map((h) => h.url), ["https://www.linkedin.com/in/bob-fixture", "https://www.linkedin.com/in/jane-fixture"]);
    assert.equal(outcome.hits[0].snippet, `Bob builds ${skill} services`);
    assert.equal(outcome.hits[1].title, "Jane Fixture - Data Engineer - Acme | LinkedIn");
    assert.equal(outcome.rejectedSearches, 1);
    assert.equal(outcome.searches, 2);
    assert.equal(outcome.usage.input_tokens, 1500);
    assert.equal(outcome.usage.server_tool_use?.web_search_requests, 2);

    assert.equal(calls.length, 2);
    assert.equal(new URL(calls[0].url).hostname, "api.anthropic.com");
    assert.equal((calls[0].init.headers as Record<string, string>)["x-api-key"], "fixture-key");
    const body = JSON.parse(String(calls[0].init.body));
    assert.deepEqual(body.tools, [{ type: "web_search_20250305", name: "web_search", max_uses: webSearchBudget(6), allowed_domains: ["linkedin.com/in"] }]);
    assert.match(body.messages[0].content, new RegExp(`Searches, in order:\\n- ${skill}`));
    // The country of the LinkedIn address is kept after the URL is made canonical.
    assert.equal(outcome.hits[1].countryHint, "FR");
    assert.equal(outcome.hits[0].countryHint, undefined);
    // A paused turn is resumed by sending it back, with no extra user message.
    const resumed = JSON.parse(String(calls[1].init.body));
    assert.equal(resumed.messages.length, 2);
    assert.equal(resumed.messages[1].role, "assistant");
  });
});

test("each quote stays apart, a repeated quote counts once, and Claude is asked for past jobs too", async () => {
  const profile = "https://www.linkedin.com/in/eva-fixture";
  const cite = (cited_text: string) => ({ type: "web_search_result_location", url: profile, cited_text, encrypted_index: "i" });
  const done = reply({ stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 10 }, content: [
    { type: "server_tool_use", id: "s1", name: "web_search", input: { query: skill } },
    { type: "web_search_tool_result", tool_use_id: "s1", content: [{ type: "web_search_result", url: profile, title: "Eva Fixture - Acme | LinkedIn", encrypted_content: "e" }] },
    { type: "text", text: "Eva.", citations: [
      cite(`${skill} Engineer Acme Jan 2021 - Present 3 years`),
      cite("Developer Beta Mar 2017 - Dec 2020 3 years 10 months Lyon"),
      cite(`${skill} Engineer Acme Jan 2021 - Present 3 years`),
    ] },
  ] });
  await withFetch([done], async (calls) => {
    const outcome = await searchLinkedInWithClaude(clearance(), "key", { query: skill, limit: 2, role: skill, location: "Lyon", model: "claude-sonnet-5-5", queryAllowed: allowed });
    assert.ok(outcome.ok);
    assert.equal(outcome.hits[0]!.snippet, `${skill} Engineer Acme Jan 2021 - Present 3 years · Developer Beta Mar 2017 - Dec 2020 3 years 10 months Lyon`);
    const body = JSON.parse(String(calls[0]!.init.body));
    const system = body.system as string;
    // "low" left four profiles in five unquoted on a live run (shift 477).
    assert.equal(body.output_config?.effort, "medium");
    assert.match(system, /Write a line for every person who counts, not a sample/);
    assert.match(system, /past jobs included/);
    assert.match(system, /every experience entry that shows this job, current or past, with its dates/);
  });
});

test("prompt caching and the search tool version are opt-in levers, off by default", async () => {
  const done = () => reply({ stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 10 }, content: [{ type: "text", text: "None." }] });
  await withFetch([done(), done()], async (calls) => {
    const base = { query: skill, limit: 2, role: skill, location: "Lyon", model: "claude-sonnet-5-5", queryAllowed: allowed };
    await searchLinkedInWithClaude(clearance(), "key", base);
    await searchLinkedInWithClaude(clearance(), "key", { ...base, cache: true, searchTool: "web_search_20260209" });
    const [plain, levers] = calls.map((c) => JSON.parse(String(c.init.body)));
    assert.equal(plain.cache_control, undefined);
    assert.equal(plain.tools[0].type, "web_search_20250305");
    assert.deepEqual(levers.cache_control, { type: "ephemeral" });
    assert.equal(levers.tools[0].type, "web_search_20260209");
  });
});
test("the answer is streamed: searches and profiles seen are reported live, the message is rebuilt", async () => {
  const sse = (events: object[]) => events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  const body = sse([
    { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", content: [], usage: { input_tokens: 900, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "server_tool_use", id: "s1", name: "web_search", input: {} } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: `{"query":"${skill}` } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '"}' } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "web_search_tool_result", tool_use_id: "s1", content: [
      { type: "web_search_result", url: "https://fr.linkedin.com/in/ana-fixture", title: "Ana Fixture - Data Engineer - Acme | LinkedIn", encrypted_content: "e" },
      { type: "web_search_result", url: "https://www.linkedin.com/in/bo-fixture", title: "Bo Fixture - Engineer | LinkedIn", encrypted_content: "e" },
    ] } },
    { type: "content_block_stop", index: 1 },
    { type: "content_block_start", index: 2, content_block: { type: "text", text: "", citations: null } },
    { type: "content_block_delta", index: 2, delta: { type: "citations_delta", citation: { type: "web_search_result_location", url: "https://www.linkedin.com/in/bo-fixture", cited_text: `Bo builds ${skill}`, encrypted_index: "i" } } },
    { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "Bo matches." } },
    { type: "content_block_stop", index: 2 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 40, server_tool_use: { web_search_requests: 1 } } },
    { type: "message_stop" },
  ]);
  // Split mid-event, as a network would.
  const chunks = [body.slice(0, 137), body.slice(137, 400), body.slice(400)].map((c) => new TextEncoder().encode(c));
  const stream = new ReadableStream({ start(controller) { for (const c of chunks) controller.enqueue(c); controller.close(); } });
  const progress: string[] = [];
  await withFetch([new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })], async (calls) => {
    const outcome = await searchLinkedInWithClaude(clearance(), "key", { query: skill, limit: 2, role: skill, location: "Paris", model: "claude-sonnet-5-5",
      queryAllowed: allowed, onProgress: (p) => progress.push(`${p.searches}/${p.planned}:${p.seen}`) });
    assert.ok(outcome.ok);
    assert.deepEqual(outcome.hits.map((h) => h.url), ["https://www.linkedin.com/in/bo-fixture", "https://www.linkedin.com/in/ana-fixture"]);
    assert.equal(outcome.hits[0]!.snippet, `Bo builds ${skill}`);
    assert.equal(outcome.hits[1]!.countryHint, "FR");
    assert.equal(outcome.usage.input_tokens, 900);
    assert.equal(outcome.usage.output_tokens, 40);
    assert.equal(outcome.searches, 1);
    assert.deepEqual(progress.map((p) => p.split(":")[1]), ["0", "0", "2"]);
    assert.match(progress[1]!, /^1\//);
    assert.equal(JSON.parse(String(calls[0]!.init.body)).stream, true);
  });
});

test("a stream that breaks is reported as unavailable, never retried", async () => {
  const body = `event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10}}}\n\nevent: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n`;
  await withFetch([new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })], async (calls) => {
    const outcome = await searchLinkedInWithClaude(clearance(), "key", { query: skill, limit: 2, role: skill, location: "Paris", model: "claude-sonnet-5-5", queryAllowed: allowed });
    assert.equal(outcome.ok, false);
    assert.equal(calls.length, 1);
  });
});

test("job-seeker searches are requested and people looking for a job rank first", async () => {
  const done = reply({ stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 10 }, content: [
    { type: "server_tool_use", id: "s1", name: "web_search", input: { query: skill } },
    { type: "web_search_tool_result", tool_use_id: "s1", content: [
      { type: "web_search_result", url: "https://www.linkedin.com/in/cited-fixture", title: "Cited Fixture - Engineer - Acme | LinkedIn", encrypted_content: "e" },
      { type: "web_search_result", url: "https://www.linkedin.com/in/open-fixture", title: "Open Fixture - Engineer | Open to new opportunities | LinkedIn", encrypted_content: "e" },
      { type: "web_search_result", url: "https://www.linkedin.com/in/seeker-fixture", title: "Seeker Fixture - #OpenToWork - Engineer | LinkedIn", encrypted_content: "e" },
    ] },
    { type: "text", text: "Cited matches.", citations: [{ type: "web_search_result_location", url: "https://www.linkedin.com/in/cited-fixture", cited_text: `${skill} engineer`, encrypted_index: "i" }] },
  ] });
  await withFetch([done], async (calls) => {
    const outcome = await searchLinkedInWithClaude(clearance(), "key", { query: skill, limit: 1, role: skill, location: "Paris", model: "claude-sonnet-5-5", queryAllowed: allowed });
    assert.ok(outcome.ok);
    // Up to 5 times the limit comes back: the role and location checks drop some.
    assert.deepEqual(outcome.hits.map((h) => h.url), ["https://www.linkedin.com/in/seeker-fixture", "https://www.linkedin.com/in/open-fixture", "https://www.linkedin.com/in/cited-fixture"]);
    const prompt = JSON.parse(String(calls[0].init.body)).messages[0].content as string;
    assert.match(prompt, /Job-seeker searches:\n- "[^"]+" \("open to work"/);
    assert.match(prompt, /"en recherche"/);
  });
});

test("the planned searches and the searcher location are sent; an unsupported location is dropped once", async () => {
  const refused = reply({ type: "error", error: { type: "invalid_request_error", message: "not a country the search provider supports" } }, 400);
  const done = reply({ stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 1 }, content: [] });
  await withFetch([refused, done], async (calls) => {
    const outcome = await searchLinkedInWithClaude(clearance(), "key", { query: skill, limit: 6, role: skill, location: "Paris", model: "claude-sonnet-5-5",
      searches: [skill, `"${skill}" Paris`, "young graduate"], jobSeekerSearches: [`"${skill}" "open to work" Paris`],
      userLocation: { city: "Paris", country: "FR" }, queryAllowed: allowed });
    assert.ok(outcome.ok);
    assert.equal(calls.length, 2);
    const first = JSON.parse(String(calls[0].init.body));
    assert.deepEqual(first.tools[0].user_location, { type: "approximate", city: "Paris", country: "FR" });
    // Policy-failing planned searches are never asked for.
    assert.doesNotMatch(first.messages[0].content, /young graduate/);
    assert.match(first.messages[0].content, new RegExp(`- "${skill}" Paris`));
    const second = JSON.parse(String(calls[1].init.body));
    assert.equal(second.tools[0].user_location, undefined);
  });
});

test("a refused key and a network failure are reported, never retried", async () => {
  await withFetch([reply({ type: "error" }, 401)], async (calls) => {
    const outcome = await searchLinkedInWithClaude(clearance(), "bad-key", { query: skill, limit: 3, role: "", location: "", model: "claude-sonnet-5-5", queryAllowed: allowed });
    assert.equal(outcome.ok, false); assert.equal(!outcome.ok && outcome.reason, "refused"); assert.equal(calls.length, 1);
  });
  await withFetch([new Error("socket closed")], async (calls) => {
    const outcome = await searchLinkedInWithClaude(clearance(), "key", { query: skill, limit: 3, role: "", location: "", model: "claude-sonnet-5-5", queryAllowed: allowed });
    assert.equal(!outcome.ok && outcome.reason, "unavailable"); assert.equal(calls.length, 1);
  });
});

test("web search needs the workspace's own Anthropic key", () => {
  const settings = structuredClone(state.settings);
  settings.llmProviders = settings.llmProviders.map((p) => ({ ...p, apiKeyId: undefined }));
  assert.equal(webSearchAnthropicConfig(settings), null);
  const anthropic = settings.llmProviders.find((p) => p.kind === "Anthropic");
  assert.ok(anthropic);
  anthropic.enabled = true; anthropic.apiKeyId = "vault-key-id";
  assert.equal(webSearchAnthropicConfig(settings)?.apiKeyId, "vault-key-id");
});

test("each web search is priced on top of the tokens", () => {
  const tokens = estimateCostUsd("claude-sonnet-5-5", { input_tokens: 1000 });
  assert.ok(Math.abs(estimateCostUsd("claude-sonnet-5-5", { input_tokens: 1000, server_tool_use: { web_search_requests: 3 } }) - tokens - 0.03) < 1e-9);
});

test("the plan accepts web search and GitHub and runs web search first", () => {
  const plan = [{ source: "GitHub", query: skill, limit: 2 }, { source: "WebSearch", query: skill, limit: 2 }] as const;
  assert.ok(SourcePlanSchema.safeParse(plan).success);
  assert.deepEqual(orderedSteps([...plan]).map((s) => s.source), ["WebSearch", "GitHub"]);
  assert.equal(SourcePlanSchema.safeParse([...plan, { source: "LinkedIn", query: skill, limit: 2 }]).success, false, "the Apify source is retired");
});

function runFixture() {
  const ws = { state: structuredClone(state), updatedAt: "v1" };
  ws.state.candidates = [];
  const target = ws.state.campaigns[0];
  let stored: CampaignSourcingJob = { id: crypto.randomUUID(), workspace_id: crypto.randomUUID(), actor_id: crypto.randomUUID(),
    campaign_id: target.id, campaign_snapshot: campaignSourcingBasis(target), status: "active",
    steps: orderedSteps([{ source: "WebSearch", query: skill, limit: 5 }]), revision: 0, claim_token: null, claim_until: null, created_at: new Date().toISOString() };
  const receipts: { source: string; settled?: boolean }[] = [];
  let searches = 0;
  const repo: UnifiedRunRepository = {
    readWorkspace: async () => structuredClone(ws),
    claim: async (job, token, steps) => {
      if (job.revision !== stored.revision) return false;
      stored = { ...stored, steps: structuredClone(steps), revision: stored.revision + 1, claim_token: token, claim_until: new Date(Date.now() + 180_000).toISOString() };
      return true;
    },
    bind: async (_job, _token, steps) => { stored.steps = structuredClone(steps); },
    reserve: async (source) => { receipts.push({ source }); return "receipt"; },
    settle: async (_id, succeeded) => { receipts[receipts.length - 1].settled = succeeded; },
    finish: async (_job, _token, steps, _expected, next) => {
      if (next) { ws.state = structuredClone(next); ws.updatedAt += "x"; }
      stored = { ...stored, steps: structuredClone(steps), status: jobStatus(steps), claim_token: null, claim_until: null, revision: stored.revision + 1 };
      return "saved";
    },
  };
  const providers: UnifiedProviders = {
    github: async () => [],
    webSearch: async (_c, query) => {
      searches++; assert.equal(query, skill);
      return { ok: true, hits: [{ url: "https://www.linkedin.com/in/jane-fixture", title: "Jane Fixture - Backend Engineer - Acme | LinkedIn", snippet: `Builds ${skill} services` }] };
    },
  };
  return { ws, repo, providers, receipts, job: () => structuredClone(stored), searches: () => searches,
    interrupt: () => { stored.steps[0].status = "starting"; } };
}

test("a web search step saves scored LinkedIn leads with their source and no invented contact details", async () => {
  const f = runFixture();
  await advanceUnifiedRun(f.job(), f.repo, f.providers);
  assert.equal(f.job().status, "completed");
  assert.deepEqual([f.job().steps[0].found, f.job().steps[0].added], [1, 1]);
  const candidate = f.ws.state.candidates[0];
  assert.equal(candidate.linkedinUrl, "https://www.linkedin.com/in/jane-fixture");
  assert.equal(candidate.sourcePlatform, "LinkedIn");
  assert.equal(candidate.name, "Jane Fixture");
  assert.equal(candidate.currentCompany, "Acme");
  assert.equal(candidate.email, "");
  assert.equal(candidate.yearsExperience, null);
  assert.equal(candidate.sourceRunId, f.job().id);
  assert.deepEqual(f.receipts, [{ source: "WebSearch", settled: true }]);
});

test("an interrupted web search is never repeated automatically", async () => {
  const f = runFixture();
  f.interrupt();
  await advanceUnifiedRun(f.job(), f.repo, f.providers);
  assert.equal(f.searches(), 0);
  assert.equal(f.job().steps[0].status, "uncertain");
  assert.match(f.job().steps[0].error ?? "", /no paid retry/);
});

test("a failed web search is explicit and settles its receipt as failed", async () => {
  const f = runFixture();
  f.providers.webSearch = async () => ({ ok: false, error: "Add an Anthropic key in Settings before searching the web." });
  await advanceUnifiedRun(f.job(), f.repo, f.providers);
  assert.equal(f.job().status, "failed");
  assert.match(f.job().steps[0].error ?? "", /Anthropic key/);
  assert.equal(f.ws.state.candidates.length, 0);
  assert.deepEqual(f.receipts, [{ source: "WebSearch", settled: false }]);
});

test("a refusal carries the provider's own words, never a key", () => {
  assert.equal(providerErrorDetail({ type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }),
    "Your credit balance is too low to access the Anthropic API.");
  assert.equal(providerErrorDetail({ error: { message: "bad key sk-ant-api03-abcdefghijkl" } }), "bad key [key]");
  assert.equal(providerErrorDetail(null), undefined);
});
