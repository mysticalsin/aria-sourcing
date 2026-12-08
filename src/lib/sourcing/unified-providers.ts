import "server-only";
import type { SourcingWorkspace, UnifiedProviders } from "./unified-run";
import { searchGithubUsers } from "./github";
import { searchStackOverflow } from "./stack-overflow";
import { tagsOf } from "./stack-overflow-tags";
import { searchLinkedInWithClaude, webSearchAnthropicConfig } from "./claude-web-search";
import { validateSourcingQuery } from "./query-policy";
import { linkedInSearchPlan, placePhrases, searcherLocation } from "./linkedin-search-plan";
import { webSearchBudget } from "./unified-contract";
import { aiSpendGate, recordAiSpend, type AiActor } from "@/lib/ai/spend";

/**
 * The providers of a durable campaign run (GitHub, then Claude web search over
 * public LinkedIn profiles). `resolveAnthropicKey` turns the workspace's
 * configured vault key id into the secret: the signed-in operator's vault
 * read on the route, the delegating user's workspace for the agents runner.
 * `actor`: the user the run is for (the operator, or the autopilot's owner):
 * their monthly AI quota applies and the web searches are billed to them.
 */
export function unifiedProviders(
  readWorkspace: () => Promise<SourcingWorkspace>,
  resolveAnthropicKey: (apiKeyId: string | undefined) => Promise<string>,
  actor?: AiActor | null,
): UnifiedProviders {
  return {
    github: (clearance, query, count, signal) => searchGithubUsers(clearance, query, count, process.env.GITHUB_TOKEN ?? "", signal),
    stackOverflow: (clearance, query, count, signal) => searchStackOverflow(clearance, tagsOf(query), count, process.env.STACKEXCHANGE_KEY ?? "", signal),
    webSearch: async (clearance, query, count, campaign, signal, offset = 0, onProgress) => {
      const config = webSearchAnthropicConfig((await readWorkspace()).state.settings);
      const key = config ? await resolveAnthropicKey(config.apiKeyId) : "";
      if (!config || !key) return { ok: false, error: "Add an Anthropic key in Settings → AI & Models before searching the web." };
      const budget = await aiSpendGate(actor);
      if (!budget.ok) return { ok: false, error: `${budget.reason} No search was made.` };
      const jd = campaign.jobAnalysis;
      const plan = linkedInSearchPlan({ reviewedQuery: query, jd, budget: webSearchBudget(count) + 3, offset });
      const outcome = await searchLinkedInWithClaude(clearance, key, { query, limit: count, model: config.model, signal,
        role: jd.title, location: placePhrases(jd)[0] ?? jd.location ?? "",
        searches: plan.searches, jobSeekerSearches: plan.jobSeekerSearches, userLocation: searcherLocation(jd),
        queryAllowed: (q) => validateSourcingQuery("LinkedIn", q, campaign).ok, onProgress });
      await recordAiSpend({ task: "sourcing", activity: "web-sourcing", model: config.model, usage: outcome.usage, actor });
      if (outcome.ok) return { ok: true, hits: outcome.hits };
      const said = outcome.detail ? ` Anthropic said (${outcome.status}): "${outcome.detail}"` : outcome.status ? ` (HTTP ${outcome.status})` : "";
      return { ok: false, error: outcome.reason === "refused"
        ? `Anthropic refused the web search.${said} Check the key, its credits and that web search is enabled for your Anthropic organization.`
        : `Web search is temporarily unavailable.${said} Start a new run later; no automatic retry was made.` };
    },
  };
}
