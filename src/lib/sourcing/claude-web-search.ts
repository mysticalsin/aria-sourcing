import "server-only";
import { DEFAULT_MODEL, anthropicHeaders, anthropicSupportsEffort, resolveAiProvider, type AiProviderSettings } from "@/lib/ai/provider";
import type { AnthropicUsage } from "@/lib/ai/usage";
import { fetchAnthropicWithRetry } from "@/lib/ai/anthropic-retry";
import { SOURCING_PROVIDER_HOSTS, sourcingFetch, type ProviderClearance } from "./provider-transport";
import { webSearchBudget } from "./unified-contract";
import type { SearchHit } from "./web-leads";
import { detectJobSeeking } from "./job-seeking";
import { countryFromLinkedInUrl } from "@/lib/geo/places";
import { clip, wellFormed } from "@/lib/utils";
import { jobSeekerQueries } from "./linkedin-search-plan";

export { jobSeekerQueries };

/* LinkedIn discovery through Claude's server-side web search.

   Claude searches a public search engine, restricted to linkedin.com/in, for
   the operator's reviewed query and a few close variants. Nothing logs in to
   LinkedIn, opens a browser or hides what it is: the searches run at
   Anthropic and only indexed public results come back.

   The profiles are built from the search results themselves (URL, page title,
   the text Claude cited), never from Claude's prose, so a profile can only
   exist if a search returned it. Results from a search whose query fails the
   sourcing policy (protected criteria, unrelated to the role) are dropped. */

const ENDPOINT = `https://${SOURCING_PROVIDER_HOSTS.Anthropic}/v1/messages`;
/** A long search turn can pause; each resume is a new request. Enough rounds
 *  for every planned search to run. */
const MAX_REQUESTS = 5;

/** Uses the workspace's own Anthropic key (Settings), never the server's. */
export function webSearchAnthropicConfig(settings: AiProviderSettings): { apiKeyId: string; model: string } | null {
  const provider = (settings.llmProviders ?? []).find((p) => p.enabled && p.kind === "Anthropic" && p.apiKeyId);
  if (!provider?.apiKeyId) return null;
  const resolved = resolveAiProvider(settings, "sourcing");
  const model = resolved?.provider === "anthropic" && resolved.model ? resolved.model : DEFAULT_MODEL.anthropic;
  return { apiKeyId: provider.apiKeyId, model };
}

/** https://www.linkedin.com/in/<slug>, or null for anything that is not a public profile page. */
export function canonicalLinkedInProfileUrl(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!/^(?:www\.|[a-z]{2}\.)?linkedin\.com$/i.test(url.hostname)) return null;
  const match = /^\/in\/([A-Za-z0-9%_-]{3,100})(?:\/[a-z]{2})?\/?$/.exec(url.pathname);
  return match ? `https://www.linkedin.com/in/${match[1]}` : null;
}

export interface WebSearchRequest {
  query: string;
  limit: number;
  role: string;
  location: string;
  model: string;
  /** The searches to make, in order (linkedin-search-plan.ts). Without a
   *  plan, the reviewed query and the job-seeker searches. */
  searches?: string[];
  jobSeekerSearches?: string[];
  /** Approximate searcher location, so local results rank first. */
  userLocation?: { city?: string; country: string } | null;
  /** The sourcing policy, applied to every query Claude actually ran. */
  queryAllowed: (query: string) => boolean;
  signal?: AbortSignal;
  /** Called as searches run and profiles come back (the answer is streamed). */
  onProgress?: (progress: WebSearchProgress) => void;
  /** Cost levers, off by default: measured on 16 paid runs (2026-12-10,
   *  scripts/bench-web-search.mts, .scratch/ai-cost-optimization/) and both
   *  rejected. Caching costs +12% (a run reads its results once, so the cache
   *  write is never repaid); web_search_20260209 costs +3% and loses every
   *  citation (place stated 7 vs 54 profiles). Re-measure before turning on. */
  cache?: boolean;
  searchTool?: "web_search_20250305" | "web_search_20260209";
}

/** How far a search turn is: searches made of those planned, LinkedIn
 *  profiles seen in their results so far. */
export interface WebSearchProgress { searches: number; planned: number; seen: number }

export type WebSearchOutcome =
  | { ok: true; hits: SearchHit[]; searches: number; rejectedSearches: number; usage: AnthropicUsage }
  | { ok: false; reason: "refused" | "unavailable"; status: number; usage: AnthropicUsage; detail?: string };

/** The provider's own words for a refused request ("Your credit balance is
 *  too low..."), without anything that looks like a key. */
export function providerErrorDetail(body: unknown): string | undefined {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  const message = error && typeof error.message === "string" ? error.message : "";
  const clean = message.replace(/sk-[A-Za-z0-9_-]{8,}/g, "[key]").replace(/\s+/g, " ").trim().slice(0, 240);
  return clean || undefined;
}

const SYSTEM = `You find candidates for a recruiter by searching public LinkedIn profile pages with the web_search tool.

Rules:
- Search only for the role in the request. Make every search listed in the request, exactly as written and in that order, then the job-seeker searches, exactly as written. If searches remain, at most two close variants: a synonym of the job title or a required skill, always with the location.
- Never search on age, gender, ethnicity, religion, nationality, disability, family status, schools or universities.
- When you are done, go through every profile the searches returned, one by one, including those whose title shows only a name and a company. Read the headline, the about text, the whole experience list (past jobs included) and the page's structured data ("jobTitle", "worksFor", "address"): a person counts when their current job or a past job is this role. Write a line for every person who counts, not a sample: a profile without a line is treated as unchecked.
- For each person who counts, write one line with these quotes, each copied exactly from the search result: every experience entry that shows this job, current or past, with its dates, length and place as the page writes them (such as "Ingénieur DevOps Sopra Steria Feb 2020 - Present 4 years 11 months Lyon"); the about text or post where they state their years in the job, if any (such as "10 ans en tant qu'ingénieur DevOps"); then the location line (such as "Lyon, Auvergne-Rhône-Alpes, France" or "Greater Lyon Area") or the structured data that holds it (such as "addressLocality":"Lyon" or "worksFor":[{"name":"Groupe SNCF","location":"Greater Lyon Area"}]). With no experience entry shown, quote the headline or passage that shows the job.
- Put first the people whose result says they are looking for a job, open to work or available ("Open to work", "En recherche", "Disponible"), and quote those words.
- Leave out recruiters, students and interns (unless the role asks for them), people whose headline and experience list never show this job, and people whose result shows they live far from the requested location. Never invent a person, a title, a date, a place or a detail.`;

/** Results kept for the role and location checks (lead-relevance.ts,
 *  geo/target.ts). They are already paid for: a low cap only throws good
 *  profiles away (shift 475: a run hit a cap of 100 exactly). */
export function webSearchHitCap(limit: number): number {
  return Math.min(250, Math.max(limit, limit * 5));
}

/** The quoted text kept per profile: enough for several experience lines
 *  (web-leads.ts reads the jobs in it and keeps 300 characters to show). */
const CITED_TEXT_MAX = 1500;

type Block = Record<string, unknown>;
const isRecord = (v: unknown): v is Block => typeof v === "object" && v !== null && !Array.isArray(v);

class StreamError extends Error {}

/**
 * A streamed Messages answer (server-sent events) rebuilt into the message
 * it describes: content blocks, stop reason, usage. `onBlock` sees each
 * block as it starts (a search, its results), so the run can show progress
 * while Claude searches (owner 2026-12-07: "0 profiles" for minutes). A
 * JSON body (an error, a test's mock) is read as JSON.
 */
export async function readAnswer(response: Response, onBlock: (block: Block) => void = () => {}): Promise<unknown> {
  if (!(response.headers.get("content-type") ?? "").includes("text/event-stream") || !response.body) {
    return response.json().catch(() => null);
  }
  const content: Block[] = [];
  const inputs = new Map<number, string>();
  let message: Block = {};
  let usage: Block = {};
  let stop: unknown = null;
  const handle = (data: string) => {
    let event: unknown;
    try { event = JSON.parse(data); } catch { return; }
    if (!isRecord(event)) return;
    const index = typeof event.index === "number" ? event.index : -1;
    switch (event.type) {
      case "message_start":
        if (isRecord(event.message)) {
          message = event.message;
          if (isRecord(event.message.usage)) usage = { ...event.message.usage };
        }
        break;
      case "content_block_start":
        if (index >= 0 && isRecord(event.content_block)) {
          content[index] = { ...event.content_block };
          onBlock(content[index]!);
        }
        break;
      case "content_block_delta": {
        const block = content[index];
        const delta = event.delta;
        if (!block || !isRecord(delta)) break;
        if (delta.type === "text_delta" && typeof delta.text === "string") block.text = String(block.text ?? "") + delta.text;
        else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") inputs.set(index, (inputs.get(index) ?? "") + delta.partial_json);
        else if (delta.type === "citations_delta" && isRecord(delta.citation)) block.citations = [...(Array.isArray(block.citations) ? block.citations : []), delta.citation];
        else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") block.thinking = String(block.thinking ?? "") + delta.thinking;
        else if (delta.type === "signature_delta" && typeof delta.signature === "string") block.signature = delta.signature;
        break;
      }
      case "content_block_stop":
        if (content[index] && inputs.has(index)) {
          try { content[index]!.input = JSON.parse(inputs.get(index) || "{}"); } catch { content[index]!.input = {}; }
        }
        break;
      case "message_delta":
        if (isRecord(event.delta) && event.delta.stop_reason !== undefined) stop = event.delta.stop_reason;
        if (isRecord(event.usage)) usage = { ...usage, ...event.usage };
        break;
      case "error":
        throw new StreamError(isRecord(event.error) && typeof event.error.type === "string" ? event.error.type : "stream error");
    }
  };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done }).replace(/\r\n/g, "\n");
    let cut;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const raw = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const data = raw.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
      if (data) handle(data);
    }
    if (done) break;
  }
  return { ...message, content: content.filter(Boolean), stop_reason: stop, usage };
}
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

function addUsage(total: AnthropicUsage, raw: unknown): void {
  if (!isRecord(raw)) return;
  total.input_tokens = count(total.input_tokens) + count(raw.input_tokens);
  total.output_tokens = count(total.output_tokens) + count(raw.output_tokens);
  total.cache_read_input_tokens = count(total.cache_read_input_tokens) + count(raw.cache_read_input_tokens);
  total.cache_creation_input_tokens = count(total.cache_creation_input_tokens) + count(raw.cache_creation_input_tokens);
  const server = isRecord(raw.server_tool_use) ? raw.server_tool_use : {};
  total.server_tool_use = { web_search_requests: count(total.server_tool_use?.web_search_requests) + count(server.web_search_requests) };
}

/** LinkedIn titles read "Name – Title – Company | LinkedIn"; extractLead splits on " - ". */
const normalizeTitle = (title: string) => wellFormed(title).replace(/\s+[–—]\s+/g, " - ").trim();

export async function searchLinkedInWithClaude(clearance: ProviderClearance, key: string, request: WebSearchRequest): Promise<WebSearchOutcome> {
  const usage: AnthropicUsage = {};
  const searches = (request.searches?.length ? request.searches : [request.query]).filter((q) => request.queryAllowed(q));
  const seekerSearches = (request.jobSeekerSearches ?? jobSeekerQueries(request.role, request.location)).filter((q) => request.queryAllowed(q));
  // Every planned search plus two variants, never fewer than the old budget.
  const maxUses = Math.min(16, Math.max(webSearchBudget(request.limit), searches.length + seekerSearches.length + 2));
  const messages: { role: "user" | "assistant"; content: unknown }[] = [{ role: "user", content:
    `Searches, in order:\n${searches.map((q) => `- ${q}`).join("\n")}\n` +
    (seekerSearches.length ? `Job-seeker searches:\n${seekerSearches.map((q) => `- ${q}`).join("\n")}\n` : "") +
    `Role: ${request.role}\nLocation: ${request.location || "not specified"}\nFind up to ${webSearchHitCap(request.limit)} matching profiles, people looking for a job first.` }];
  let userLocation = request.userLocation ?? null;
  const queries = new Map<string, string>();
  const found = new Map<string, { title: string; order: number; countryHint?: string }>();
  /** Which searches returned each profile (evidence the page mentions the role). */
  const matched = new Map<string, Set<string>>();
  const cited = new Map<string, string>();
  let rejectedSearches = 0, searchErrors = 0, okSearches = 0;
  // Live progress: searches started, LinkedIn profiles seen in their results.
  const planned = searches.length + seekerSearches.length;
  const seen = new Set<string>();
  let started = 0;
  const report = () => request.onProgress?.({ searches: started, planned, seen: seen.size });
  const onBlock = (block: Block) => {
    if (block.type === "server_tool_use" && block.name === "web_search") {
      started += 1;
      report();
    } else if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
      for (const result of block.content.filter(isRecord)) {
        const url = typeof result.url === "string" ? canonicalLinkedInProfileUrl(result.url) : null;
        if (url) seen.add(url);
      }
      report();
    }
  };
  report();

  for (let round = 0; round < MAX_REQUESTS; round++) {
    let response: Response;
    try {
      // Refused for load (429/529/503, not billed): wait and send again.
      response = await fetchAnthropicWithRetry(() => sourcingFetch(clearance, ENDPOINT, { method: "POST", headers: anthropicHeaders(key), signal: request.signal,
        body: JSON.stringify({
          model: request.model, max_tokens: 16000, system: SYSTEM, messages, stream: true,
          ...(request.cache ? { cache_control: { type: "ephemeral" } } : {}),
          tools: [{ type: request.searchTool ?? "web_search_20250305", name: "web_search", max_uses: maxUses, allowed_domains: ["linkedin.com/in"],
            ...(userLocation ? { user_location: { type: "approximate", ...userLocation } } : {}) }],
          // "low" wrote lines for about a fifth of 128 results (shift 477,
          // 6.5k output tokens): the profiles left unquoted lose their
          // experience, place and role evidence.
          ...(anthropicSupportsEffort(request.model) ? { output_config: { effort: "medium" } } : {}),
        }) }), { signal: request.signal });
    } catch {
      return { ok: false, reason: "unavailable", status: 0, usage };
    }
    let json: unknown;
    try {
      json = response.ok ? await readAnswer(response, onBlock) : await response.json().catch(() => null);
    } catch {
      // The stream broke (overloaded, cut): what was paid stays unknown; no retry.
      return { ok: false, reason: "unavailable", status: response.status, usage };
    }
    // A searcher location the search provider does not support is refused
    // before any search runs: ask again without it, once.
    if (response.status === 400 && userLocation && round === 0) {
      userLocation = null;
      round--;
      continue;
    }
    if (!response.ok || !isRecord(json)) {
      const refused = response.status >= 400 && response.status < 500 && response.status !== 429;
      return { ok: false, reason: refused ? "refused" : "unavailable", status: response.status, usage, detail: providerErrorDetail(json) };
    }
    addUsage(usage, json.usage);
    const content = Array.isArray(json.content) ? json.content.filter(isRecord) : [];
    for (const block of content) {
      if (block.type === "server_tool_use" && block.name === "web_search" && typeof block.id === "string") {
        queries.set(block.id, isRecord(block.input) && typeof block.input.query === "string" ? block.input.query : "");
      } else if (block.type === "web_search_tool_result") {
        if (!Array.isArray(block.content)) { searchErrors++; continue; }
        if (!request.queryAllowed(queries.get(String(block.tool_use_id)) ?? "")) { rejectedSearches++; continue; }
        okSearches++;
        const ranQuery = queries.get(String(block.tool_use_id)) ?? "";
        for (const result of block.content.filter(isRecord)) {
          const url = typeof result.url === "string" ? canonicalLinkedInProfileUrl(result.url) : null;
          if (url && ranQuery) matched.set(url, (matched.get(url) ?? new Set<string>()).add(ranQuery));
          if (url && !found.has(url)) {
            found.set(url, { title: typeof result.title === "string" ? normalizeTitle(result.title) : "", order: found.size,
              countryHint: countryFromLinkedInUrl(String(result.url)) ?? undefined });
          }
        }
      } else if (block.type === "text" && Array.isArray(block.citations)) {
        for (const citation of block.citations.filter(isRecord)) {
          const url = typeof citation.url === "string" ? canonicalLinkedInProfileUrl(citation.url) : null;
          if (!url || typeof citation.cited_text !== "string") continue;
          // Each quote kept apart (" · "), so one job's line never runs into
          // the next quote; a quote made twice counts once.
          const quote = wellFormed(citation.cited_text).trim();
          const before = cited.get(url);
          if (!quote || (before && before.includes(quote))) continue;
          cited.set(url, clip(before ? `${before} · ${quote}` : quote, CITED_TEXT_MAX));
        }
      }
    }
    if (json.stop_reason !== "pause_turn" || queries.size >= maxUses) break;
    messages.push({ role: "assistant", content: json.content });
  }

  if (found.size === 0 && okSearches === 0 && searchErrors > 0) return { ok: false, reason: "unavailable", status: 200, usage };
  // People whose result says they are looking for a job first, then open to
  // offers; within each, results Claude cited as matching the role first.
  const seeking = (url: string, title: string) => {
    const status = detectJobSeeking(`${title} · ${cited.get(url) ?? ""}`)?.status;
    return status === "seeking" ? 2 : status === "open" ? 1 : 0;
  };
  const hits = [...found.entries()]
    .map(([url, value]) => ({ url, ...value, rank: seeking(url, value.title) }))
    .sort((x, y) => y.rank - x.rank || Number(cited.has(y.url)) - Number(cited.has(x.url)) || x.order - y.order)
    .slice(0, webSearchHitCap(request.limit))
    .map(({ url, title, countryHint }) => ({ url, title, snippet: cited.get(url) ?? "", ...(countryHint ? { countryHint } : {}),
      matchedQueries: [...(matched.get(url) ?? [])].slice(0, 8) }));
  return { ok: true, hits, searches: count(usage.server_tool_use?.web_search_requests) || queries.size, rejectedSearches, usage };
}
