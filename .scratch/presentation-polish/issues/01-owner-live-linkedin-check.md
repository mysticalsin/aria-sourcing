# Owner: one real LinkedIn search on :3010
Status: ready-for-human

Run "Find candidates" on a :3010 campaign whose brief names a city (LinkedIn
via web search, 20-30 profiles). Check: the search area line, the planned
searches, the "Why N profiles were left out" reasons, the places of the people
kept. Spends the workspace Anthropic key (about $0.10-0.30 a run).

Seen 2026-12-04: the last run of the "AI Engineer" campaign on :3010 failed
with "Anthropic refused the web search. Check the key, its credits and that
web search is enabled for your Anthropic organization" (an older run). Check
the key in Settings > AI & Models and that web search is allowed in the
Anthropic console before the demo.

Tune if needed: `src/lib/geo/target.ts` (default radius 40/50 km),
`src/lib/geo/gazetteer.ts` (missing city), `linkedin-search-plan.ts`.
