# AI cost of LinkedIn sourcing: baseline, levers, measured verdicts

Owner request 2026-12-10: estimate what sourcing 10,000 LinkedIn candidates
costs in Claude API spend, then cut it without losing sourcing quality.

## Where the money goes (ledger on :3010, December 2026)

`web-sourcing` (Claude web search over public LinkedIn pages, Sonnet 5.5) is
99.8% of AI spend: 23 runs, $8.43, so $0.37 per run. A run is about 102k
input tokens (the search results the model reads), 5k output tokens (one
quoted line per profile) and 11-12 searches at $0.01. Brief extraction
(Haiku) and first-contact drafts (Sonnet, $0.0046 each) are negligible.
Extension full reads, scoring and GitHub cost no Claude money.

## Bench (2026-12-10, `scripts/bench-web-search.mts`, $5.64, 16 paid runs)

Four briefs (Senior Data Engineer Paris, Ingenieur DevOps Lyon, Ingenieur
FPGA Toulouse, Controleur de gestion Nantes), limit 20, same search plan
for every variant. "Valid" = passes ARIA's role and area checks; "role
shown" = valid and the result itself shows the role (not "to verify");
"place stated" = the result states where the person lives.

| Variant | Cost / run | Valid / run | Role shown (4 runs) | Place stated | Quoted |
|---|---|---|---|---|---|
| Sonnet 5.5 (current) | $0.399 | 71.5 | 91 | 54 | 76 |
| + prompt caching | $0.449 (+12%) | 72.3 | 95 | 61 | 82 |
| Haiku 5.5 + caching | $0.150 (-62%) | 74.0 | 71 (-22%) | 10 (-81%) | 10 |
| Sonnet + web_search_20260209 + caching | $0.412 (+3%) | 69.8 | 63 (-31%) | 7 | 0 |

Raw results (personal data, gitignored): `var/bench-web-search/2026-12-10/`.

## Verdicts

- **Reserve: adopted** (cefb8eae). With limit 20, a run kept 80 of 286
  valid profiles over the 4 runs; the other 206 were paid for and thrown
  away. They now go to the campaign's reserve. Caveat: the run keeps
  role-shown profiles first, so the reserve is mostly "to verify" (31 of 206
  role shown); the extension's full read confirms or drops them.
- **Prompt caching: rejected.** A run reads its search results once (one
  round), so the 1.25x cache write is never repaid.
- **Haiku 5.5: rejected.** 62% cheaper, but it almost never quotes the
  profile (10 quotes vs 76): place stated for 10 profiles vs 54, so the
  search-area check falls back to the LinkedIn country page.
- **Dynamic filtering (web_search_20260209): rejected.** Same cost, no
  citations at all.

## 10,000 candidates, sourcing only (Sonnet 5.5, $0.40 per run)

| Counting | Before (keep 20) | With the reserve |
|---|---|---|
| Every valid profile | 500 runs, ~$200 | ~140 runs, ~$56 (+ repeat-run duplicates, not measured) |
| Role-shown profiles only | ~667 runs, ~$266 | ~440 runs, ~$176 |

Not measured yet: duplicates when one campaign runs many times (the search
plan rotates its variants by run), and how many "to verify" profiles the
extension confirms.
