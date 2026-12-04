// Candidate discovery from Stack Overflow through the public Stack Exchange
// API: the people who answered the most (and best-voted) questions on the
// role's skills, this month and all time. Free and keyless (300 requests a
// day per server address; STACKEXCHANGE_KEY, also free, raises it to 10,000).
// READ-ONLY: public profiles only; no login, no scraping, no email.
//
// A top answerer has shown the skill in public, which a headline does not.
// Their profile often states a location (filtered on the campaign's search
// area later) and a website.

import { sourcingFetch, type ProviderClearance } from "@/lib/sourcing/provider-transport";
import type { WebLead } from "@/lib/sourcing/web-leads";
import { clip } from "@/lib/utils";

export { stackOverflowQuery, stackOverflowTag, tagsOf } from "./stack-overflow-tags";

const API = "https://api.stackexchange.com/2.3";

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Stack Exchange returns HTML entities in names and locations. */
function decode(text: string): string {
  return text.replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

async function get(clearance: ProviderClearance, path: string, params: Record<string, string>, key: string, signal?: AbortSignal): Promise<Json[]> {
  const url = new URL(`${API}${path}`);
  url.searchParams.set("site", "stackoverflow");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  if (key) url.searchParams.set("key", key);
  const res = await sourcingFetch(clearance, url, {
    headers: { Accept: "application/json", "User-Agent": "aria-sourcing" },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Stack Exchange API ${res.status}`);
  const body: unknown = await res.json();
  return isObj(body) && Array.isArray(body.items) ? body.items.filter(isObj) : [];
}

const YEAR_MS = 365 * 86_400_000;

/**
 * Top answerers on these tags, best first, with their stated location.
 * People not seen on Stack Overflow for a year are left out.
 */
export async function searchStackOverflow(
  clearance: ProviderClearance,
  tags: string[],
  count: number,
  key: string,
  signal?: AbortSignal,
  now = Date.now(),
): Promise<WebLead[]> {
  const scores = new Map<number, { score: number; tags: Set<string> }>();
  for (const tag of tags.slice(0, 3)) {
    for (const period of ["month", "all_time"] as const) {
      const items = await get(clearance, `/tags/${encodeURIComponent(tag)}/top-answerers/${period}`, { pagesize: "30" }, key, signal);
      for (const item of items) {
        const user = isObj(item.user) ? item.user : null;
        const id = num(user?.user_id);
        if (!id || str(user?.user_type) !== "registered") continue;
        const entry = scores.get(id) ?? { score: 0, tags: new Set<string>() };
        // This month's answers weigh more: the person is active now.
        entry.score += num(item.score) * (period === "month" ? 5 : 1);
        entry.tags.add(tag);
        scores.set(id, entry);
      }
    }
  }
  const ranked = [...scores.entries()].sort((a, b) => b[1].tags.size - a[1].tags.size || b[1].score - a[1].score).slice(0, 100);
  if (ranked.length === 0) return [];
  const users = await get(clearance, `/users/${ranked.map(([id]) => id).join(";")}`, { pagesize: "100" }, key, signal);
  const byId = new Map(users.map((u) => [num(u.user_id), u]));
  const leads: WebLead[] = [];
  for (const [id, entry] of ranked) {
    const user = byId.get(id);
    if (!user) continue;
    const lastSeen = num(user.last_access_date) * 1000;
    if (lastSeen && now - lastSeen > YEAR_MS) continue;
    const link = str(user.link);
    if (!/^https:\/\/stackoverflow\.com\/users\/\d+/.test(link)) continue;
    const location = decode(str(user.location)).trim();
    const reputation = num(user.reputation);
    const website = str(user.website_url).trim();
    const tagList = [...entry.tags].join(", ");
    leads.push({
      name: clip(decode(str(user.display_name)).trim(), 160) || `Stack Overflow user ${id}`,
      title: "",
      company: "",
      url: link,
      snippet: `Top answerer on Stack Overflow for ${tagList} · reputation ${reputation.toLocaleString("en")}` +
        (website ? ` · website ${website.slice(0, 120)}` : ""),
      ...(location ? { location: clip(location, 120) } : {}),
    });
    if (leads.length >= Math.max(count * 3, count)) break;
  }
  return leads;
}
