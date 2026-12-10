/* ============================================================================
   Web search cost bench (owner 2026-12-10): the same LinkedIn search, on the
   same briefs, with each cost lever, measured on real paid runs.

   Spends real money on the workspace's Anthropic key (about $0.10-0.60 per
   run). Never run it from the test gate. Usage, from the gate image on the
   stack's network (the key is decrypted here, never printed or written):

     ENC_SECRET=<api_keys.secret> DATA_ENCRYPTION_KEY=<stack key> \
     node --experimental-test-module-mocks --import tsx scripts/bench-web-search.mts \
       <campaign.json> <out dir> [variant ids] [max usd]

   <campaign.json>: a reviewed campaign (its brief is the template of the four
   briefs below). Writes one JSON per run (profiles included: personal data,
   keep the out dir under var/, which is gitignored) and prints counts only.
   ========================================================================== */

import { mock } from "node:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Campaign } from "../src/lib/types";

mock.module("server-only", { namedExports: {} });
const { searchLinkedInWithClaude, canonicalLinkedInProfileUrl } = await import("../src/lib/sourcing/claude-web-search");
const { clearWebSearchDiscovery } = await import("../src/lib/sourcing/provider-egress");
const { linkedInSearchPlan, placePhrases, searcherLocation } = await import("../src/lib/sourcing/linkedin-search-plan");
const { webSearchBudget } = await import("../src/lib/sourcing/unified-contract");
const { validateSourcingQuery } = await import("../src/lib/sourcing/query-policy");
const { extractLead } = await import("../src/lib/sourcing/web-leads");
const { mapWebSearchCandidates } = await import("../src/lib/sourcing/candidate-mappers");
const { roleToVerify } = await import("../src/lib/sourcing/role-check");
const { estimateCostUsd } = await import("../src/lib/ai/usage");
const { decryptSecret } = await import("../src/lib/crypto-secrets");

const [templatePath, outDir, variantArg, maxUsdArg] = process.argv.slice(2);
if (!templatePath || !outDir) throw new Error("Usage: bench-web-search.mts <campaign.json> <out dir> [variants] [max usd]");
const key = decryptSecret(process.env.ENC_SECRET ?? "");
if (!key.startsWith("sk-ant-")) throw new Error("No usable Anthropic key (ENC_SECRET / DATA_ENCRYPTION_KEY).");
const maxUsd = Number(maxUsdArg ?? 10);
const template = JSON.parse(readFileSync(templatePath, "utf8")) as Campaign;

interface Brief { id: string; query: string; jd: Partial<Campaign["jobAnalysis"]> }
const BRIEFS: Brief[] = [
  { id: "data-paris", query: "\"Data Engineer\" Python Paris", jd: {} },
  { id: "devops-lyon", query: "\"Ingénieur DevOps\" Kubernetes Lyon", jd: {
    title: "Ingénieur DevOps", titleVariants: ["DevOps Engineer", "Site Reliability Engineer", "Ingénieur Cloud"],
    requiredSkills: ["Kubernetes", "Terraform", "AWS", "Docker", "CI/CD"], niceToHaveSkills: ["Ansible", "GitLab CI"],
    location: "Lyon", department: "Plateforme", seniority: "Mid", minYearsExperience: 3, language: "fr" } },
  { id: "fpga-toulouse", query: "\"Ingénieur FPGA\" VHDL Toulouse", jd: {
    title: "Ingénieur FPGA", titleVariants: ["FPGA Engineer", "Ingénieur conception FPGA", "Ingénieur électronique numérique"],
    requiredSkills: ["VHDL", "FPGA", "Verilog", "Xilinx Vivado"], niceToHaveSkills: ["SystemVerilog", "DO-254"],
    location: "Toulouse", department: "Électronique", seniority: "Senior", minYearsExperience: 5, language: "fr" } },
  { id: "controle-nantes", query: "\"Contrôleur de gestion\" Nantes", jd: {
    title: "Contrôleur de gestion", titleVariants: ["Financial Controller", "Business Controller", "Contrôleuse de gestion"],
    requiredSkills: ["Contrôle de gestion", "Excel", "Reporting", "Budget"], niceToHaveSkills: ["SAP", "Power BI"],
    location: "Nantes", department: "Finance", seniority: "Mid", minYearsExperience: 3, language: "fr" } },
];

interface Variant { id: string; model: string; cache: boolean; searchTool?: "web_search_20250305" | "web_search_20260209" }
const VARIANTS: Variant[] = [
  { id: "sonnet", model: "claude-sonnet-5-5", cache: false },
  { id: "sonnet-cache", model: "claude-sonnet-5-5", cache: true },
  { id: "haiku-cache", model: "claude-haiku-5-5", cache: true },
  { id: "sonnet-dyn-cache", model: "claude-sonnet-5-5", cache: true, searchTool: "web_search_20260209" },
];
const variants = variantArg ? VARIANTS.filter((v) => variantArg.split(",").includes(v.id)) : VARIANTS;

function campaignFor(brief: Brief): Campaign {
  const c = structuredClone(template);
  c.id = `bench_${brief.id}`;
  c.title = brief.jd.title ?? c.title;
  c.jobAnalysis = { ...c.jobAnalysis, ...brief.jd, validationWarnings: [] };
  c.sourcingStrategy = { ...c.sourcingStrategy, geoTargets: [c.jobAnalysis.location ?? ""], excludedCompanies: [] };
  return c;
}

let spent = 0;
async function run(brief: Brief, variant: Variant) {
  const campaign = campaignFor(brief);
  const jd = campaign.jobAnalysis;
  const limit = 20;
  const plan = linkedInSearchPlan({ reviewedQuery: brief.query, jd, budget: webSearchBudget(limit) + 3, offset: 0 });
  const cleared = clearWebSearchDiscovery({ query: brief.query }, campaign);
  if (!cleared.ok) throw new Error(`${brief.id}: ${cleared.error}`);
  const started = Date.now();
  const outcome = await searchLinkedInWithClaude(cleared.clearance, key, {
    query: brief.query, limit, model: variant.model, role: jd.title, location: placePhrases(jd)[0] ?? jd.location ?? "",
    searches: plan.searches, jobSeekerSearches: plan.jobSeekerSearches, userLocation: searcherLocation(jd),
    queryAllowed: (q) => validateSourcingQuery("LinkedIn", q, campaign).ok, signal: AbortSignal.timeout(300_000),
    cache: variant.cache, searchTool: variant.searchTool,
  });
  const ms = Date.now() - started;
  const cost = estimateCostUsd(variant.model, outcome.usage);
  spent += cost;
  if (!outcome.ok) return { brief: brief.id, variant: variant.id, ok: false, reason: outcome.reason, status: outcome.status, detail: outcome.detail, usage: outcome.usage, cost, ms };
  const hits = outcome.hits.flatMap((h) => { const url = canonicalLinkedInProfileUrl(h.url); return url ? [{ ...h, url }] : []; });
  const mapped = mapWebSearchCandidates(hits.map((h) => extractLead(h, "LinkedIn")), campaign, brief.query, "LinkedIn", []);
  const valid = mapped.accepted;
  return {
    brief: brief.id, variant: variant.id, model: variant.model, ok: true, ms, cost, usage: outcome.usage,
    searches: outcome.searches, rejectedSearches: outcome.rejectedSearches,
    hits: hits.length, quoted: hits.filter((h) => h.snippet).length,
    valid: valid.length, toVerify: valid.filter(roleToVerify).length,
    withYears: valid.filter((c) => c.yearsExperience !== null && c.yearsExperience !== undefined).length,
    withPlace: valid.filter((c) => c.location && !c.location.endsWith("(LinkedIn page)")).length,
    exclusions: Object.entries(mapped.skipped.reduce<Record<string, number>>((n, s) => ({ ...n, [s.reason.slice(0, 60)]: (n[s.reason.slice(0, 60)] ?? 0) + 1 }), {})),
    profiles: valid.map((c) => ({ url: c.linkedinUrl, title: c.currentTitle, company: c.currentCompany, location: c.location,
      years: c.yearsExperience ?? null, toVerify: roleToVerify(c) })),
  };
}

mkdirSync(outDir, { recursive: true });
const results: Awaited<ReturnType<typeof run>>[] = [];
for (const brief of BRIEFS) {
  if (spent >= maxUsd) { console.log(`Stopped: $${spent.toFixed(2)} spent (cap $${maxUsd}).`); break; }
  const batch = await Promise.all(variants.map((v) => run(brief, v).catch((e: Error) => ({ brief: brief.id, variant: v.id, ok: false, reason: e.message.slice(0, 200), cost: 0, ms: 0 }))));
  for (const r of batch) {
    results.push(r);
    writeFileSync(path.join(outDir, `${r.brief}--${r.variant}.json`), JSON.stringify(r, null, 1));
    const u = "usage" in r ? r.usage : undefined;
    console.log([r.brief, r.variant, r.ok ? "ok" : `FAILED ${"reason" in r ? r.reason : ""}`, `$${r.cost.toFixed(3)}`, `${Math.round(r.ms / 1000)}s`,
      u ? `in=${u.input_tokens ?? 0} cw=${u.cache_creation_input_tokens ?? 0} cr=${u.cache_read_input_tokens ?? 0} out=${u.output_tokens ?? 0}` : "",
      "hits" in r ? `searches=${r.searches} hits=${r.hits} quoted=${r.quoted} valid=${r.valid} toVerify=${r.toVerify} years=${r.withYears} place=${r.withPlace}` : ""].join(" | "));
  }
}
writeFileSync(path.join(outDir, "all.json"), JSON.stringify(results, null, 1));
console.log(`Total spent: $${spent.toFixed(2)}`);
