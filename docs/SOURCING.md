# ARIA Sourcing — Architecture & Operations Guide

This document describes the sourcing experience as implemented on `mbe-branch` after
the demo cleanup (October 2026). Line references point at the code that backed each
claim when it was written and drift as the code moves; the file paths stay accurate.

For the broader system map (sourcing agent, outreach, local stack), see
[`docs/ARCHITECTURE.md`](./ARCHITECTURE.md). This file goes one layer deeper on sourcing,
scoring, enrichment, and the candidate corpus specifically.

---

## 1. Overview

ARIA sourcing turns a job description into a scored, deduplicated candidate list, then
hands off to a human-approved outreach flow. The pipeline is:

```
JD intake → campaign → multi-provider discovery → deterministic scoring
  → cost-aware enrichment → approval-gated outreach handoff
```

Nothing sends itself. Every outbound message requires a recorded human approval
(the `outreach_approvals` table, the "never auto-send" gate). Sourcing and enrichment are read/discovery operations against public or
vendor-licensed data; nothing in this document authorizes automated messaging.

### Two-mode runtime

ARIA runs in one of two modes, decided centrally by `src/lib/supabase/config.ts:19`:

| Mode | Trigger | State & identity | Side effects |
|---|---|---|---|
| **DEMO** | No `NEXT_PUBLIC_SUPABASE_URL`/`NEXT_PUBLIC_SUPABASE_ANON_KEY` | Synthetic seed data, browser `localStorage` (`src/lib/seed.ts`, `src/lib/store.ts`) | Dry-run only; no login gate |
| **LIVE** | Supabase env vars present | Supabase Auth + Postgres + RLS, normalized authority tables | Real provider calls and DB writes, gated by role/RLS |

Production **fails closed**: `assertSupabaseConfiguredInProd()` and `prodFailClosed()`
(`src/lib/supabase/config.ts:55-80`) throw / return `503` if `NODE_ENV=production` and
Supabase isn't configured — the app refuses to silently fall back into open DEMO
behavior (no login gate, implicit admin) in production. The one sanctioned exception is
`NEXT_PUBLIC_ENABLE_DEMO_LOGIN=true`, a deliberately public showcase deployment
(`config.ts:92-106`) that still keeps all outreach dry-run.

---

## 2. The sourcing pipeline

### Reviewed campaign launch

In a connected workspace, **Run sourcing** opens one source review: LinkedIn via
web search first, GitHub optionally alongside it, editable role-bound queries
and a maximum of 1–20 profiles per selected source. Creating a campaign makes no
provider call.

"LinkedIn via web search" (`src/lib/sourcing/claude-web-search.ts`) runs
Claude's server-side web search, restricted to public `linkedin.com/in` pages:
the reviewed query plus a few close variants, 2 to 5 searches per run
(`webSearchBudget` in `src/lib/sourcing/unified-contract.ts`). It needs the
workspace Anthropic key, linked on the Anthropic provider in **Settings → AI &
Models**, and costs $0.01 per search plus tokens. Candidates come from the
search results (name, headline, link, cited text), never from the model's
prose. Every query Claude actually ran is checked against the sourcing policy;
results of a refused query are discarded. GitHub needs no key.

`/api/source/campaign` records a `campaign_sourcing_jobs` row before executing
any source. The campaign page advances persisted steps every four seconds;
closing the page pauses subsequent operations. Returning resumes the stored
run, including after a server restart. No additional container or background
worker is required.

Each source displays actual found, added, duplicate and excluded counts.
Profile limits are not a quoted price. Missing configuration (no Anthropic key,
AI budget reached) is reported before a run is created.

Paid starts are marked before egress and protected by a compare-and-swap lease.
A web search interrupted before its results were saved is marked **Needs
review** (`uncertain`) and never searched again automatically. A source failure
does not discard the other source's successful results. The engine re-checks
every web-search hit with `canonicalLinkedInProfileUrl` and counts any other
URL as excluded.

Candidates and source completion commit in one database transaction, with a
workspace version check and dedupe against the latest state. Reruns normalize
LinkedIn/GitHub URL variants and nonblank email; names alone are not identity
proof. Each candidate retains its source run, profile link and observed signals.
Unknown titles, email, and tenure remain unknown. The preview proposes the next
review action; outreach still requires human approval.

Provider reservations share an independent 100-runs/day workspace ceiling. This
replaces a stale reference to retired loop controls in the baseline function;
apply migrations `0003_unified_campaign_sourcing.sql` and
`0004_provider_run_binding.sql`, never edit the baseline. Provider tables retain
their private ACL. Only the initiating operator can advance a run; an
administrator can also close it if that operator loses access.

Fixture tests cover source ordering, refresh, concurrency, interrupted starts,
partial failures, role/workspace authority, URL validation and concurrent state
edits. `tests/db/unified-sourcing.sql` exercises the actual SQL transaction in
the Docker database security gate. A real provider smoke test still requires
an operator-selected low cap and a configured Anthropic key.

**Apify (retired 2026-11-06).** The LinkedIn profile-search source
(`harvestapi/linkedin-profile-search`), its name/school filter dialog, its
routes and its Settings key were removed: the owner will not use Apify. A step
saved by an older run with source `LinkedIn` now ends `failed` ("LinkedIn
search through Apify was removed…") without any provider call. Historical
`provider_runs` rows keep the `Apify` label.

### Providers

| Provider | Platform id | Discovery mechanism | Key requirement | Notes |
|---|---|---|---|---|
| GitHub | `GitHub` | GitHub Users Search API, read-only | None — keyless by default (60 req/hr/IP anonymous, 5,000/hr with optional `GITHUB_TOKEN`) | `src/lib/sourcing/github.ts:1-17` |
| LinkedIn via web search | `LinkedIn` | Claude server-side web search restricted to `linkedin.com/in` | Workspace Anthropic key, linked in **Settings → AI & Models** | `src/lib/sourcing/claude-web-search.ts`; campaign sourcing only |
| Web search (LinkedIn / Stack Overflow / Dribbble / Behance) | `LinkedIn`, `Stack Overflow`, `Dribbble`, `Behance` | `site:`-scoped Tavily web search, honest User-Agent, SSRF-guarded | Workspace-stored Tavily key, or `TAVILY_API_KEY` env fallback | `src/lib/sourcing/web-leads.ts:1-9`, `src/lib/ai/web-tools.ts:191-256`; sourcing agent tool |

All provider keys except `GITHUB_TOKEN` and the Tavily env fallback are entered via
**Settings → API Keys**, encrypted at rest, and never sent to the browser
(`validateApiKeyFormat` in `src/lib/providers.ts` does client-safe format checks
before the key is even submitted).

### The sourcing agent

A campaign's **Run agent** button (`src/components/run/agent-run-stream.tsx`) calls
`runCampaignSourcing` (`src/lib/sourcing/campaign-run.ts`), which goes through the
canonical store action `sourceNextBatch`. In a live workspace that action calls
`/api/sourcing-agent`, which runs in-process in one of two modes:

| Mode | When | What happens |
|---|---|---|
| `cloud` | An LLM provider (Anthropic or an OpenAI-compatible API) is configured in Settings with a workspace key | A bounded tool loop (`src/lib/ai/tool-loop.ts`) lets the model call `search_candidates` (`src/lib/ai/sourcing-tools.ts`), which runs the real GitHub / web-search pipeline. The model only picks already-scored real people and drafts first-touch copy; it never invents a candidate, score or URL. |
| `deterministic` | No LLM provider configured | The reviewed GitHub queries of the campaign run directly; no model is called. |

Every run is recorded through `src/lib/sourcing/learning-authority.ts`
(`beginSourcingRun` / `completeSourcingRun`), which also enforces a daily quota and
returns feedback receipts. An explicit demo deployment (no Supabase) uses the synthetic
`Talent Pool` source instead.

### Discover → map → score → dedupe → commit

The canonical path (the sourcing-agent flow in `src/lib/store/sourcing-actions.ts`) runs:

1. **Discover** — a provider adapter returns raw results (GitHub users, web-search hits).
2. **Map** — `candidateFromSourcingAgentDto` / the platform-specific mapper
   (`src/lib/sourcing/candidate-mappers.ts`) normalizes raw provider data into the
   `Candidate` shape.
3. **Score** — `scoreCandidate(candidate, campaign.jobAnalysis, weights)`
   (`src/lib/store/sourcing-actions.ts:750`) computes the 6-dimension composite (§3).
4. **Dedupe** — `dedupeCandidates(scored, previous.candidates, …)`
   (`src/lib/store/sourcing-actions.ts:757`, `src/lib/rules.ts:233`) drops anything that
   collides with an existing candidate or falls inside the recontact window.
5. **Commit** — the accepted, scored, deduped batch is written into the live workspace
   document / DB inside one `commitPersisted` transaction.

(One helper, `candidate-mappers.ts`'s `scoreAndDedupe`, runs the last two steps in the
opposite order — dedupe before score — for the direct web-lead mapping path. Functionally
equivalent for de-duplication purposes; the sourcing-agent path above is the primary,
reviewed flow.)

### Dedupe keys and the 90-day recontact window

`dedupeCandidates` (`src/lib/rules.ts:233-294`) rejects an incoming candidate on the
first key that collides with an existing one, checked in this order:

1. Non-blank **email** (case-insensitive)
2. **LinkedIn URL** (case-insensitive)
3. **GitHub URL** (case-insensitive)
4. **Source URL** (case-insensitive — catches Stack Overflow/Dribbble/Behance profiles
   with no dedicated URL field)
5. **Excluded company** (`campaign.sourcingStrategy.excludedCompanies`)
6. **Current/hiring company** match
7. **Recontact window**: `daysSince(cand.lastContactedAt) < DEDUPE_WINDOW_DAYS`

```ts
// src/lib/rules.ts:16-17
export const MIN_SCORE_FLOOR = 70;
export const DEDUPE_WINDOW_DAYS = 90;
```

A blank email is never treated as a dedupe key (`rules.ts:254-256`) — real sourced
profiles (GitHub, in particular) frequently have no public email, and two candidates
with no email shouldn't collide on that absence.

### LinkedIn result quality and job seekers (2026-12-03)

Owner: "most profiles found do not match, and most are already employed; put
the people looking for a job first, still write to the others".

- **Searches.** Besides the reviewed query, Claude runs two job-seeker
  searches built from the role title and location
  (`jobSeekerQueries` in `claude-web-search.ts`): `"<title>" ("open to work" OR
  "opentowork" OR "looking for new opportunities")` and the French
  `"<title>" ("en recherche" OR "disponible immédiatement" OR "à l'écoute")`.
  Both go through the sourcing query policy like any other search. The search
  budget is 4 to 7 searches (`webSearchBudget`), and up to twice the requested
  number of results come back (`webSearchHitCap`).
- **Role check.** A LinkedIn result becomes a candidate only when its own text
  (headline, company, the text Claude cited) shows the role
  (`linkedInLeadRelevance` in `lead-relevance.ts`): the job title's words
  (French and English forms count as one word: "Ingénieur Data" = "Data
  Engineer"; all of one or two words, two of three, half of four or more), or
  at least two required skills (one when the brief lists one). Recruiters and
  students/interns are left out unless the role is one; a result showing only
  a name and an employer is left out. Each exclusion is a skipped entry with
  its reason. Other web platforms (Stack Overflow, Dribbble, Behance) are not
  filtered: their result titles hold no headline.
- **Job-seeking signal.** `detectJobSeeking` (`job-seeking.ts`) reads the
  headline and snippet: `seeking` ("#OpenToWork", "En recherche d'emploi",
  "Looking for a new role", "Disponible immédiatement"...) or `open` ("Open to
  new opportunities", "À l'écoute du marché"). A negation ("not open to work",
  "pas en recherche") cancels it; in a recruiter's or hiring text only the
  unambiguous markers count. It is stored as `candidate.jobSeeking` with the
  quoted words, shown as an "Open to work" / "Open to offers" badge (table,
  drawer), cleared on erasure. Nothing found means "not stated", not
  "employed". GitHub bios and the sourcing-agent path get the same reading;
  stored candidates were read once at `STATE_VERSION` 23.
- **Order.** `compareForOutreach`: looking for a job, then open to offers,
  then the rest, best match first within each group. Used by the run (which
  keeps the requested number), the Candidates page (default sort "Open to work
  first", plus an Availability filter), the campaign candidate list, pipeline
  columns, the campaign autopilot's picks and the draft fan-out. The score is
  unchanged and the autopilot's minimum score still applies.

---

### Search area, search plan and free sources (2026-12-04)

Owner: few LinkedIn candidates, not the best, and many in the wrong country
or city. What changed:

- **The workplace is kept.** With a cloud parser the brief analysis used to
  drop `location`; it is now in the extraction schema (kept only when the
  text states it). French work modes ("hybride", "2 jours de télétravail")
  are read. Workplace, search radius and other titles are editable at
  creation and on the campaign.
- **Search area** (`src/lib/geo/`): an offline gazetteer (countries with
  their LinkedIn subdomains, ~330 cities and regions with coordinates)
  turns the brief into an area: within 40 km (on-site) or 50 km (hybrid,
  unspecified) of the workplace, or the radius the campaign sets, or the
  whole country; remote roles search the countries the brief names
  (Europe/EMEA/Benelux expand). A LinkedIn, GitHub or Stack Overflow profile
  whose stated place, or LinkedIn country page (`de.linkedin.com`), is
  outside the area is skipped with the reason ("Based in Lyon, 392 km from
  Paris (search area: 50 km)"); a profile showing no place is kept, its
  location score neutral. Neighbouring countries near the area are not
  refused on the country page alone (Geneva for Annecy). A profile added by
  name is never refused for its place. The location score uses distances.
- **Search plan** (`linkedin-search-plan.ts`): the searches are built on the
  server: the reviewed query (a plain phrase, `"Title" skill place`, no
  longer the LinkedIn Recruiter boolean), the title and approved title
  variants with the place as LinkedIn members write it ("Paris",
  "Île-de-France"), title + skills, and the two job-seeker searches. The
  web search tool gets the searcher's approximate location (local results
  first). Each run starts on other variants. Up to 50 profiles and 6-12
  searches a run; skipped reasons are grouped on the run panel.
- **Free sources**: Stack Overflow top answerers on the role's tags (public
  Stack Exchange API, no key needed, up to 20 a run) and, on the campaign,
  people from other campaigns who score 70+ on this brief (read-only: a
  person exists once per workspace).
- **Brief insights** (`src/lib/needs/brief-insights.ts`): questions, risks
  and suggestions (missing or unknown place, contradictions, too many or too
  few required skills, French/English titles, notice periods). A suggestion
  is applied only by a click; approved title variants feed the search plan
  and count as the role for the query policy.

### Live test on the owner's own profile (2026-12-04 to 12-07)

Owner: "source me from my LinkedIn profile, at most $5, the sourcing must be
reliable". Campaign "Ingénieur DevOps Senior" (Lyon, hybrid, CDI) written
from his public profile; 10 runs, $4.54 of Anthropic spend.

- He was found by a company search ("DevOps" Mantu Lyon), not by "Title
  City" searches: those surface the same ~150 profiles of the area whatever
  the variant. Target companies were added, then removed at the owner's
  request (2026-12-07: "on va éviter de cibler par entreprise"); see
  "Past experience" below for what replaced them.
- His public page is titled "Name - Mantu" with no headline, like about half
  of LinkedIn results. Claude cites a passage showing the job when the
  result content has one (his post "plus de 10 ans en tant qu'ingénieur
  DevOps"); otherwise the profile is kept only on search evidence and marked
  **"Role to verify"** (listed after confirmed profiles, filter "Role check").
- Reading a run: "found" (results), "added (N role shown, M to verify)",
  "duplicates (K completed)" (known profiles whose blanks were filled),
  "excluded" with the reasons and, on the latest run only, the people left
  out with their links.
- Most results carry no cited place: the LinkedIn country page fills
  "France (LinkedIn page)"; the search area is enforced by the searches
  themselves, a stated place out of the area is excluded.
- Bugs the live runs found and fixed: the brief lost its workplace with a
  cloud parser; "CDI, temps plein" blocked creation; results beyond a cap of
  100 were paid and dropped; a place regex backtracked exponentially; a
  styled-letter headline cut in half made the save fail (Postgres refuses
  lone surrogates); the page sidebar of other people was read as the person.

### Past experience (2026-12-07)

Owner: "look at the candidates' past experience too, to target the right
ones". A public LinkedIn page lists every job with its dates, length and
place ("Sopra Steria Graphic Ingénieur DevOps Sopra Steria Feb 2020 - Present
4 years 11 months Lyon"; French page "janv. 2016 - aujourd’hui · 8 ans 11
mois"). Claude now quotes, for each person, every experience entry that
shows the job, current or past, and their own words about their years in
it; `src/lib/sourcing/experience-evidence.ts` reads those quotes back.

- **Role check** (`lead-relevance.ts`): a current job in the role confirms a
  "Name - Company" page (no more "Role to verify"); a past job in the role
  keeps the person with "Past role: <job, employer, dates>; the headline now
  reads ..."; "10 ans en tant qu'ingénieur DevOps" confirms too. A current
  internship is a student profile. An internship never counts as time in
  the role.
- **Fields**: `currentTitle`, `currentCompany` and the place ("Lyon (current
  job)") from the current job when the page title has none;
  `Candidate.experience` (drawer "Work history", jobs in the role first);
  `Candidate.experienceShown` = years of experience and years in the role.
  Those years are lower bounds (a result shows part of a page; "Present" is
  when the engine read the page, so the page's own length is used), never
  copied into `yearsExperience`.
- **Score**: the experience dimension uses `experienceShown` when it settles
  the band (at least the minimum, or past the ceiling); a shorter view stays
  neutral (50), since the rest of the history is not shown.
- **Searches**: up to two fixed searches on how people describe their past,
  in the brief title's language only (`"en tant qu'ingénieur DevOps" Lyon`,
  then the first approved variant in French), in place of the company
  searches. With a small budget they leave room for a rotating variant.
- **Structured data**: LinkedIn pages carry schema.org data Claude can quote
  (`"jobTitle"`, `"worksFor":[{"name","location"}]`, `"addressLocality"`);
  `structuredProfile()` reads the title, current employer and places, and the
  JSON is never shown as profile text.
- **Anonymization** now clears `experience`, `experienceShown`,
  `education` and `languages` (employers and places are identifying; they
  were kept before).
- **Validation run** (owner's $3 allowance, 2026-12-07, $0.51): 128 found,
  23 added (6 role shown, 17 to verify), 76 duplicates (6 completed with a
  work history), 29 excluded. The owner was NOT among the 128 results: the
  experience search did not surface his page without the company name.
  Three problems, fixed after the run: at effort "low" Claude wrote lines
  for about a fifth of the results (6.5k output tokens; now "medium" and a
  line required for every profile); `"as a DevOps Engineer" Lyon` returned
  people abroad and a man named Lyon (experience searches now in the brief's
  language only); a page's JSON data appeared in a candidate's activity (now
  read as data, never shown).
- **Second run** (same allowance, data wiped first, same brief, $0.53):
  110 found, 40 added (18 role shown, 22 to verify), 49 beyond the limit of
  40, 21 excluded. The owner was again absent from all results. Output rose
  only to 9.2k tokens at effort "medium". Of the 40 kept, 4 texts hold a
  dated job list; most results carry only LinkedIn's summary line
  ("Experience: Atos · Education: ... · Location: Lyon"), which names the
  current employer and place but no past job. **Conclusion**: the past
  experience is read wherever the search result holds it, but the public
  search engine rarely returns it; reading it for everyone needs the full
  profile (the person's own browser, issue 02). A "Scrum Master" job was
  read as a degree (fixed).
- **Stated years** (owner: "find me by my latest experiences, not by my
  employer"). His public page hides his job titles (signed-out view: Mantu,
  places, Isitech, languages); his trade is public only in a post: "Après
  plus de 10 ans en tant qu'ingénieur DevOps". Two fixed searches now read
  what people write about their years, from the brief's minimum
  (`seniorityQueries`): `"10 ans" "ingénieur DevOps" Lyon` and `"ans
  d'expérience" "ingénieur DevOps" Lyon`; up to 16 searches a run.
- **Third run** (data wiped, same brief, limit 100, $0.55): 123 found, 93
  added (21 role shown, 72 to verify), 30 excluded. **The owner was found,
  ranked first of 93** (score 65: his own words give "at least 10 years in
  the role", Experience fit 94; place not shown, neutral). Most likely by
  the new stated-years search: the two runs without it had the same "en
  tant que" search and did not return his page (which search returned a
  profile is not stored).
- **Add to ARIA** (extension v0.4): reads the signed-in page, so every job
  with its title and dates; see docs/linkedin-bridge.md.

## 3. Signal-aware scoring

`src/lib/scoring.ts` is the deterministic scorer: one /100 composite of seven
weighted dimensions, with a per-dimension `rationale` the drawer shows.

**Model 3 (2026-12-07).** Owner: "why 65 on a job that fits me?" His
breakdown: skills unknown (50, 51 % of the weight), experience 94 (33 %),
location unknown (50, 15 %). Nothing measured whether the person does the
job at all. Model 3:

- **Role match** (new, default weight 24 of 100; defaults now role 24,
  skills 28, experience 16, company stage 8, industry 8, location 10,
  activity 6): the headline names the role (or an approved variant) 95; a
  current job in the work history names it 95; the person's own words
  ("10 ans en tant qu'ingénieur DevOps") 90; a close job now (the trade word
  without the rest: "SRE / Cloud DevOps") 75; a past job in the role 82 /
  72 / 60 / 50 as it ended within 2 / 5 / 10 years or longer ago; another job
  25; nothing shown ("Role to verify") unknown, 50.
- A **complete work history** (`experienceShown.complete`: the profile read
  in the recruiter's browser lists every job) settles the experience band
  below the minimum too; a partial view stays neutral.
- Weights saved before the role existed take its default; loading the
  workspace (STATE_VERSION 24) adds it to every campaign and rescores.
- His record: search result 71 (role 90 from his words, experience 94,
  skills and place unknown); the same profile read in the browser (headline,
  Lyon, three skills, full history) 88 (tests/scoring-model.mts).

**Model 2 (2026-11-25).** The owner saw most sourced profiles under 40. On the
local workspace, all eleven LinkedIn profiles found by web search scored 22-32:
experience, industry and location are never in a search snippet, and each
counted as 30; worse, a snippet naming 1 of 7 required skills scored the skills
dimension 12, below a profile with no skill seen at all (30), because a skill
not shown in 160 characters counted as missing. Model 2 fixes both: what a
profile does not show is **unknown** (neutral, 50), not a near-fail, and only a
checked or complete profile can show that a skill is missing. The same eleven
profiles now score 50-58; profiles with verified data move up or down from
there. Stored candidates are rescored once when the workspace loads
(`STATE_VERSION` 22, `store/migrations.ts`).

### The six weighted dimensions

```ts
export const DEFAULT_SCORING_WEIGHTS: ScoringWeights = {
  skills: 34,
  experience: 22,
  companyStage: 12,
  industry: 12,
  location: 10,
  activity: 10,
};
```

| Dimension | Default weight | What it measures |
|---|---|---|
| Skills match | 34 | The brief's required (85%) and nice-to-have (15%) skills found in `techStack` |
| Experience fit | 22 | `yearsExperience` vs. the brief's min/max band |
| Company-stage fit | 12 | Overlap with `companyStageTarget` (Seed → Public) |
| Industry overlap | 12 | Overlap with `industryExperience` |
| Location & timezone | 10 | Region/place/timezone match, remote-aware, accent-insensitive |
| Signal & activity | 10 | Recency/strength of a public activity signal |

### Three states per dimension

- **`scored`**: the candidate has data for it; the dimension's own scorer runs.
- **`not_applicable`**: the brief does not ask for it (no years band, no stage
  target, no industry, no skills, no place/region/timezone/Europe focus, no
  activity signal). It is left out and the other weights fill the 100 points.
- **`unknown`**: the brief asks, the profile does not show it yet. It counts as
  `UNKNOWN_SCORE = 50` and says so: "Requested, unknown so far (not shown in the
  profile): counts as neutral (50) until verified." A verified mismatch (too few
  years, far from the region, a skill missing from a checked profile) scores
  low on its own.

### Skills: seen, missing, or not shown

`matchSkills` compares across spellings and aliases ("ReactJS" = "React",
"Golang" = "Go", "Postgres" = "PostgreSQL", "k8s" = "Kubernetes") and accepts a
skill when every word of the brief's phrase is in one of the candidate's skills
("Python" in "Python 3"). Each brief skill found counts 100. One not found
counts 0 when the skill list is complete (`skillEvidenceComplete`: a recruiter
checked the skills in "Verify the profile", which sets `skillsCheckedAt`; an
enrichment provider supplied them; or a full demo profile), and 50 otherwise
(a snippet or a short bio is never complete). A brief without nice-to-have
skills scores the required ones over the full 100.

### Composite and the contact floor

The composite is the weight-normalised sum over the applicable dimensions; the
breakdown keeps every weight, contribution and rationale. Settings >
Approval gate holds the minimum score to contact (default 70) and a switch,
"Block messages below the minimum score" (`enforceMinScoreToContact`, on by
default). Off, a message to a lower-scored candidate can be approved with a
warning in the approval checks (`rules.ts`), and the candidate's next action no
longer asks to verify fit for the score alone (`candidate-review.ts`).
Automatic outreach batches keep the floor either way, and the campaign
autopilot keeps its own minimum score.

---

## 4. Enrichment

Operator flow: [Review a sourced candidate](CANDIDATE-REVIEW.md). The unified
enrichment route accepts a saved `candidateId`, requested `want` fields and an
optional bounded budget hint. It resolves profile ownership, campaign readiness,
exclusions and scoring from the authenticated workspace rather than a client
profile payload. The caller persists the complete richness/scoring patch before
reporting success; provider failures retain distinct attempt outcomes.

`src/lib/enrichment/*` (commit `8bda068`, "unified multi-provider enrichment
orchestrator"; commit `acd69a9`, "home experience/education/languages instead of
discarding them") is the cost-aware waterfall that fills in missing candidate fields
after discovery.

### Cost-ascending waterfall

`orchestrateEnrichment` (`src/lib/enrichment/orchestrator.ts:105-191`) is server-only. It:

1. Filters `ENRICHMENT_PROVIDERS` (`src/lib/enrichment/registry.ts:59-116`) to those that
   (a) can fill at least one wanted field, and (b) can resolve an identity key for this
   specific candidate (`provider.keyField(candidate) != null`).
2. Sorts the eligible providers **cheapest-first**.

   No provider is registered today: `ENRICHMENT_PROVIDERS` is `[]` and
   `ENRICHMENT_RUNNERS` is `{}`. Apify, the only one, was retired on 2026-11-06.
   The candidate drawer says "No enrichment provider is set up. Add verified
   contact details by hand." A new licensed provider is one registry entry
   (with the `keyProvider` whose stored key unlocks it) plus one runner. The
   runner must apply identity-lookup hygiene itself (the retired Apify runner
   used `clearIdentityResolution`), and the open spend-authority gaps listed in
   `_relay/codex-findings.md` must be closed first.

3. Runs each provider in turn until the wanted fields are covered, the caller's
   `budgetRemaining` (cost-unit budget) hits zero, or a **45-second wall-clock deadline**
   (`ORCH_DEADLINE_MS = 45_000`, `orchestrator.ts:22`) is reached — kept comfortably under
   the platform's 60s route cap so a request never 504s and strands an already-spent
   cheap-provider result.
4. Each provider resolves its *own* identity from the candidate's universal fields
   (`keyField`), so a candidate discovered by one source can still be enriched by
   another provider.
5. On completion, if a `JobAnalysis` was supplied, the candidate is re-scored
   (`scoreCandidate`, `orchestrator.ts:185-188`) — enrichment can move a candidate's
   composite once real skills/experience/location data replaces an `unknown` anchor.

### Per-field provenance + coverage

`mergeEnrichment` (`src/lib/enrichment/merge.ts:199-240`) folds one provider's results
into the candidate field-by-field:

- A scalar field (`email`, `phone`, `headline`, `location`, `company`) is only overwritten
  if the candidate currently lacks it, **or** the new result's `confidence` beats the
  confidence already on record (`merge.ts:209-219`) — a missing confidence on either side
  defaults to `0`, so a confident new value can overwrite an unconfident stored one, but
  never the reverse.
- `skills` is a **union field** (`UNION_FIELDS`, `merge.ts:58`) — it always attempts to
  merge additively, case-insensitively de-duped, rather than gating on "already present."
- Every accepted field gets `{ provider, at, confidence }` recorded in
  `enrichment.fieldProvenance` (`merge.ts:225`) — so the UI (and any later audit) can show
  *which provider* supplied *which value* and *when*.
- `computeCoverage(candidate)` (`merge.ts:110-112`) derives "fields currently present"
  live off the candidate for homed fields, and off recorded provenance for the rest —
  this is what the orchestrator uses to decide a field is already covered and skip
  querying for it again.
- `CandidateEnrichment.status` ladders `unenriched → partial → enriched` based on whether
  the common fields (`email`, `phone`) are both covered (`deriveStatus`, `merge.ts:114-117`).

### Experience/education/languages are now homed, not discarded

Before `acd69a9`, a provider's rich `experience`/`education`/`languages` payload had nowhere
to live on `Candidate` — only the fact that a provider *supplied* them was tracked via
provenance, and the actual string arrays were dropped. That's fixed: `Candidate` now
carries dedicated optional slots —

```ts
// src/lib/types.ts:382-386
experience?: string[]; // "Title @ Company (dates)", newest first — free text, never parsed into yearsExperience
education?: string[];  // "Degree @ School (dates)"
languages?: string[];  // spoken/written languages
```

— and `merge.ts`'s `HOMED_FIELDS` set (`merge.ts:41`) plus `applyFieldValue`
(`merge.ts:160-169`) read/write them like any other homed field. A runner formats
each experience/education entry as `"Title @ Company (dates)"` /
`"Degree @ School (dates)"`. Deliberately **not** parsed into `yearsExperience` — that field carries its own
fabrication contract (`types.ts:387-389`: "Null means not provided and must never be
rendered or scored as zero years") and free-text date ranges from a scraped profile
aren't reliable enough to compute a number from.


---

## 5. The candidate corpus

All objects below are defined in `supabase/migrations/0001_baseline.sql`.

The workspace's JSONB document (`workspace_state.state->'candidates'`) remains the
single **authoritative** write path for candidates — nothing about the corpus changes
where a client writes. The corpus is a read-side compounding foundation layered on top.

### The shadow `candidates` table

The schema creates a normalized
`public.candidates` table and populates it entirely via **database triggers** —
`candidates_corpus_mirror_ins`/`_upd` fire after every insert/update to
`workspace_state` and call `sync_candidates_corpus()`, which flattens
`new.state->'candidates'` into rows. **Zero client change**: no app code calls this table
directly to write; every existing sourcing/scoring/enrichment code path above continues
writing the JSONB document exactly as before, and the mirror just happens.

The table is locked down hard: RLS is force-enabled, all grants revoked from
`public/anon/authenticated/service_role/authenticator`, and the only policy grants
access to `postgres, supabase_admin` — this table is not directly
product-readable by a tenant session; it exists purely as raw material for the read RPC
below and future corpus consumers (embeddings, redeployment).

Erasure-safety is built into the same trigger: the mirror sync query filters out any
candidate whose id matches a `candidate_erasure_suppression_tombstones` row before
inserting, and a dedicated
`cleanup_erased_candidate_mirror()` trigger on `candidate_erasure_requests` deletes the
mirrored row the moment an erasure request lands with any non-`blocked_legal_hold`
status.

### The tenant-isolated read path

The schema also defines:

- `list_workspace_candidates(campaignId, stage, source, search, sort, limit, offset)` —
  a `security definer` RPC that **checks `auth.uid()` and resolves
  `current_workspace_id()` itself** rather than trusting a caller-passed
  workspace id, so cross-tenant reads are impossible even with a crafted argument. Only
  `authenticated` has `execute`; everyone else's grant is explicitly
  revoked.
- `backfill_candidates_corpus()` / `mirror_workspace_candidates()` — the same mirroring
  logic as the trigger, callable directly for backfilling pre-existing workspaces.

The app-facing surface is `GET /api/candidates` (`src/app/api/candidates/route.ts`),
which fails closed the same way as every other production route
(`prodFailClosed()` first, then `supabaseEnabled` check, then session/role check via
`can(role, "view")`) before calling the RPC, and is gated by a **preview flag**:

```ts
// src/lib/supabase/config.ts:41-44
/** Preview-only: read /candidates listing rows from the server corpus mirror.
 *  Default off keeps the existing store-backed page path unchanged. */
export const corpusServerReadEnabled =
  process.env.NEXT_PUBLIC_ENABLE_CORPUS_SERVER_READ === "true";
```

Default off — the existing store-backed `/candidates` page keeps working unchanged until
this flag is explicitly turned on (`src/app/candidates/page.tsx:147`).

### The person model

The schema adds a derived identity layer *over* the candidate
corpus: `public.persons` (one row per resolved real person) and
`public.candidate_identities` (identity keys pointing at a person).

Linkage is **deliberately conservative**: the only identity key today is a canonical
LinkedIn personal-profile URL —

```sql
-- link_one_candidate()
if p_candidate.linkedin_url is not null
   and btrim(p_candidate.linkedin_url) ~* '^(https?://)?(www\.)?linkedin\.com/in/[^/?#]+/?(\?.*)?$' then
  v_key := lower(btrim(p_candidate.linkedin_url));
```

— i.e. `/in/...` profile URLs only, byte-for-byte canonicalized the same way the
erasure tombstones are. Anything else (name-only match, email match) is out of scope for
now — an ambiguous match (more than one existing identity row for the same normalized
URL) is treated as **no link** rather than a guess.

`link_candidate_person()` is a trigger on `public.candidates` (fires after insert/update
of `linkedin_url`) that calls `link_one_candidate()` to resolve or create the person row
and record the identity — this is how a candidate sourced under two different campaigns
(or re-sourced weeks later) still resolves to the same `person_id`.

**Fail-closed erasure GC**: `link_one_candidate()` re-checks the same erasure tombstone
table before linking (with a documented STABLE-function hoisting guard so
the check only fires when tombstones actually exist for the workspace) — a direct-DB
attempt to relink a previously-erased LinkedIn identity is blocked as defense-in-depth,
even though the normal erasure path already makes this unreachable in practice.
`gc_deleted_candidacies()` is a statement-level trigger that removes now-orphaned
`candidate_identities`/`persons` rows whenever a candidacy is deleted, so the person
layer never accumulates dangling identities.

### Framing

This is explicitly a **foundation**, not a finished feature: the shadow table, the
tenant-isolated read RPC, and the person-identity layer exist so that a future server-side
pipeline (embeddings over the corpus, cross-campaign candidate reuse, "redeployment" of an
already-sourced person into a new role) has a normalized, RLS-safe, erasure-consistent
place to read from — without ever having touched how or where a client writes a
candidate. None of embeddings, a server-side sourcing pipeline, or automated
redeployment exist yet; `corpusServerReadEnabled` gates even the read-only listing
endpoint off by default.

---

## 6. Compliance & safety

| Control | Mechanism | Where |
|---|---|---|
| Never-auto-send | DB table `outreach_approvals`, keyed to the exact message body hash; send route refuses without a matching row | `supabase/migrations/0001_baseline.sql` (`outreach_approvals`) |
| App-level approval gate | Score floor, personalization evidence, do-not-contact/unsubscribed/suppressed checks, per-channel contact-info and rate-limit checks | `checkOutreachApproval`, `src/lib/rules.ts:52-160`+ |
| Multi-tenancy | Row-Level Security on every workspace-scoped table; force-RLS on the corpus mirror and person tables | `supabase/migrations/0001_baseline.sql` |
| GDPR erasure | Legal-hold-aware, idempotency-keyed erasure transaction scrubbing every candidate-addressable store; tombstones drive corpus-mirror and person-linkage suppression | `request_candidate_erasure()` |
| Lawful basis capture | Operator-recorded `consent` / `legitimate_interest` basis with source + timestamp, required before outreach approval on any manually-entered candidate | `src/lib/candidate-lawful-basis.ts`, enforced in `rules.ts:84-97` |
| Field provenance | Per-field `{ provider, at, confidence }` on every enriched value | `src/lib/enrichment/merge.ts:225` |
| Discrimination-proxy filter | Provider-backed sourcing egress requires a `ProviderClearance`; discovery clearances are minted only after every submitted discovery field is checked for protected-class terms (age/gender/race/religion/disability/marital/nationality/university-graduation wording) and the search is bound to the approved role's own JD terms; name fields are still screened for control characters, injection and length | `src/lib/sourcing/query-policy.ts`, `src/lib/sourcing/provider-egress.ts` |
| LinkedIn policy | The server never logs into or scrapes LinkedIn; LinkedIn profiles come from public search results through Claude's web search; LinkedIn *outreach* is assisted-manual (draft → human copy/paste/send), or, when the opt-in experimental LinkedIn bridge is on, sent from the user's own browser session by the ARIA extension, one human click per message or invitation ([`docs/linkedin-bridge.md`](linkedin-bridge.md)) | `src/lib/linkedin-policy.ts:1-89` |

**Erasure request lifecycle** (`request_candidate_erasure()`): a request binds
an exact workspace + campaign + candidate + administrator + idempotency key, blocks on
an active legal hold (`candidate_legal_holds`), scrubs every candidate-addressable
operational store, and records only row counts plus opaque provider-reference hashes.
External provider-side deletion is never assumed complete — unsupported provider work is
left `manual_required` until independently closed by an operator. The same tombstone mechanism
extends to the corpus mirror and the person-identity layer,
so an erased candidate can't resurface through either.

**Lawful basis**: `recordedCandidateLawfulBasis()` only returns a basis when all three of
`lawfulBasis` (`"consent"` | `"legitimate_interest"`), `lawfulBasisSource ===
"operator_selection"`, and a canonically-formatted `lawfulBasisRecordedAt` timestamp are
present (`src/lib/candidate-lawful-basis.ts:17-29`) — a partially-filled record is treated
as no basis at all, and `checkOutreachApproval` blocks outreach to a manually-entered
candidate without one.

---

## 7. Operating it

### Key environment variables and flags

| Variable | Effect |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Presence switches the app from DEMO to LIVE mode (`supabase/config.ts:15-19`) |
| `NEXT_PUBLIC_ENABLE_DEMO_LOGIN` | Sanctioned public-demo exception to the prod fail-closed rule; outreach stays dry-run regardless |
| `NEXT_PUBLIC_ENABLE_CORPUS_SERVER_READ` | Preview flag for the `/api/candidates` server-corpus read path; default off |
| `GITHUB_TOKEN` | Optional; raises GitHub Users Search API from 60 to 5,000 req/hr — never required |
| `TAVILY_API_KEY` | Server-side fallback for web-search sourcing when no workspace Tavily key is stored |
| LLM provider keys, Tavily key | Entered via Settings → API Keys, encrypted at rest (requires `DATA_ENCRYPTION_KEY`) |

### Local stack

The demo runs with `docker compose up --build` (Next.js app + self-hosted Supabase:
Postgres, GoTrue, PostgREST, Caddy gateway). See [`DOCKER.md`](../DOCKER.md).

### Running one role end to end

1. **Intake** — recruiter enters a job description; ARIA parses it into a `JobAnalysis`
   (required/nice-to-have skills, experience band, company-stage target, industry,
   regions) and a campaign is created.
2. **Source** — the recruiter triggers one or more providers from the campaign page
   (the sourcing agent, or LinkedIn via web search and GitHub, gated by
   `campaignAllowsLiveSourcing(status)`). Each run discovers → maps →
   scores → dedupes → commits into the campaign's candidate list.
3. **Review** — candidates land sorted by match score, each with a rationale-annotated
   breakdown (§3) so a low score is explainable, not just a number.
4. **Enrich** — for a shortlisted candidate missing contact info, the recruiter adds
   verified details by hand. Once an enrichment provider is registered, the enrichment
   waterfall (§4) fills email/phone/skills/experience cheapest-provider-first and
   re-scores the candidate.
5. **Draft** — an outreach draft is generated with personalization evidence attached.
6. **Approve** — a human reviews and approves the exact draft; the approval is recorded
   against the exact message body hash.
7. **Send** — only now does `/api/outreach/send` deliver (email from a connected
   Gmail / Outlook mailbox, or Resend / SendGrid; LinkedIn is always assisted-manual
   copy/paste).
8. **Reply / schedule** — inbound replies are classified and routed to a human-review
   queue; a durable calendar-booking authority (commit `99419a1`) handles interview
   proposals with a fail-closed claim ledger.

### Owner-gated items

| Item | What it unlocks | Action |
|---|---|---|
| **LLM provider key** | `cloud` mode of the sourcing agent, AI drafting, and LinkedIn via web search (Anthropic) | Settings → API Keys, then select the provider in Settings |
| **An enrichment provider** | The enrichment waterfall (§4); none is registered since Apify was retired | Choose a licensed provider, then add its registry entry and runner |

---

## Section index

1. Overview — two-mode runtime, fail-closed production posture
2. The sourcing pipeline — providers, sourcing agent, discover→map→score→dedupe→commit, dedupe keys, 90-day recontact window
3. Signal-aware scoring — six dimensions, three states, unknown = neutral 50 (model 2), the contact floor switch
4. Enrichment — cost-ascending waterfall, per-field provenance, homed experience/education/languages
5. The candidate corpus — shadow mirror, tenant-isolated read RPC, person-identity model
6. Compliance & safety — never-auto-send, RLS, GDPR erasure, lawful basis, discrimination-proxy filter, LinkedIn policy
7. Operating it — env/flags, local stack, end-to-end run, owner-gated items
