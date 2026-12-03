---
project: MSourcing / ARIA
shift: 473
agent: claude-code
updated: 2026-11-30
status: working-app-is-3010-bridge-and-odoo-on
---

# Handoff - Shift 473

## Current state

- Owner 2026-11-30: work happens on the :3010 app only, for now (see
  Decisions). Branch `mbe-branch`; code unchanged since 931e5bba (later
  commits are docs/.gitignore).
- :3010 = compose project `aria-odoo-e2e`, image `aria-odoo-e2e-app:local`
  built at 931e5bba, API :54331, DB :54332. Its override is now durable and
  gitignored: `docker-compose.3010.local.yml` at the repo root (was in a
  /private/tmp scratchpad). App env from it: `ODOO_ENABLED`,
  `ODOO_ALLOW_HTTP`, `LINKEDIN_BRIDGE_ENABLED` (all "true"),
  `AI_DAILY_BUDGET_USD=20` (copied from `.env.local`), throwaway
  `DATA_ENCRYPTION_KEY` (the saved Odoo key depends on it: never change it).
  `env_file: !reset []`, so `.env.local` does NOT reach :3010.
  Admin login: the compose default (docker-compose.yml `demo_admin_pw`).
  No agents container and no `AGENTS_ENABLED` on :3010: the campaign
  autopilot cannot run there.
- Checks 2026-11-30 on :3010: `/api/linkedin/account` 401 without session
  (was 404 `linkedin_bridge_disabled`), 200 `{"paired":false}` signed in;
  Settings > LinkedIn shows "Connect your LinkedIn" (Playwright). Simulated
  extension: pair -> token, poll with it -> 400 validation (token accepted),
  wrong token -> 401; test pairing deleted after. Odoo on
  (`/api/integrations/odoo/config` 401 without session).
- :3000 (project `aria-sourcing`, `aria-sourcing-app:local`, older image,
  admin password = `DEMO_ADMIN_PASSWORD` from `.env`): app and agents
  containers STOPPED 2026-11-30 at the owner's request (`docker stop`,
  restart policy unless-stopped, so they stay down after a reboot; restart
  with `docker start aria-sourcing-app-1 aria-sourcing-agents-1`). Its db,
  auth, rest and gateway (:54321/:54322) still run; nothing else uses them.
  It holds the owner's real data and his paired LinkedIn account (extension
  0.3.0, last seen 2026-11-30 15:16 UTC). No autopilot rows, outbox 8 sent /
  0 queued, so nothing waits to go out if the extension comes back to it.
- No ngrok tunnel running. `.demo-accounts.local.md` (untracked, NOT
  gitignored, holds demo credentials: do NOT commit) points to an ngrok URL
  from 2026-11-17.

## Done this shift

- Owner (FR): "the bridge is disabled, make it work". Cause: the :3010
  override resets `env_file`, so `LINKEDIN_BRIDGE_ENABLED` from `.env.local`
  never reached it. Flag added to the override, app container recreated
  (`--no-deps --no-build`; other env values checked unchanged by hash).
- Owner: "the bridge no longer connects to localhost:3010". Server side fine
  (simulation above). Cause: the Chrome extension is still set to
  http://localhost:3000; it ignores ARIA pages on any other origin
  (`page-status`/`pair` need `fromAria`), so :3010 shows "Install the ARIA
  extension". Owner told how to switch (Next steps 1).
- Owner: "for now we only work on the :3010 app". Override moved to
  `docker-compose.3010.local.yml` (`.gitignore`: `/docker-compose.*.local.yml`),
  `AI_DAILY_BUDGET_USD=20` added, app recreated from it.

## Blockers

- None.

## Next steps

1. Owner, Chrome: extension popup > Settings > ARIA address
   `http://localhost:3010`, EMPTY the Pairing code field (it still holds the
   :3000 code), Save; reload http://localhost:3010/settings#linkedin and click
   "Connect in one click". If the page still says "Install the ARIA
   extension", reload the extension in chrome://extensions, then the page.
2. Optional UX fix offered to the owner, not started: when the extension is
   set to another ARIA address, tell the page so instead of showing
   "Install the ARIA extension" (background.js `page-status` + settings panel).
3. If the owner wants the autopilot on :3010: add `AGENTS_ENABLED` and
   `AGENTS_LINKEDIN_ALLOWLIST` (Tony only, as in `.env.local`) to the
   override and start the agents service with image `aria-odoo-e2e-app:local`.
   Not done: it can contact real people, wait for the owner to ask.
4. Rebuilding :3010 after a code change: build `aria-odoo-e2e-app:local` only
   (never `aria-sourcing-app:local`), same project/ports/override.
5. Owner: look at the new scores; tune `UNKNOWN_SCORE` (50) or the weights.
6. Owner: autopilot threshold vs. scoring model 2 (unverified profiles can
   now reach ~75, above the default minimum 70).
7. Carried over: ADR 0003 review, DPO on the Odoo erasure rule, IT
   prerequisites, remaining Odoo follow-ups (.scratch/odoo-integration/spec.md).

## Decisions made (don't relitigate)

- Owner 2026-11-30 (shift 473): for now, work only on the :3010 app
  (`aria-odoo-e2e`, Odoo + LinkedIn bridge on). :3000 app and agents are
  stopped (owner, same day), data kept; the shift-472 step "rebuild :3000
  from mbe-branch" is on hold.
- Owner 2026-11-26 (shift 472): `odoo` merged into mbe-branch (fast-forward)
  with the `ODOO_ENABLED` server switch, OFF by default, while the choice of
  Odoo is still open. Odoo work now happens on mbe-branch. The `odoo` branch
  was then deleted, local and origin, no tag (owner, same day). Do not
  recreate a long-lived Odoo branch.
- Owner 2026-11-12 (shift 466): the presentation shows the "POC live". Pages
  that need an integration this install does not run are left out of the
  navigation, not deleted: `OUT_OF_POC_SCOPE` in `src/components/app/nav.ts`
  (Applicants, Talent pool, Replies, Calendar, Learning loop, Wins,
  Trust & ROI, Mailboxes, Skills). Empty the set to bring them back.
- Shift 466: a LinkedIn message recorded as sent (bridge or confirmed manual
  copy) is a real send (`dryRun: false`); the dry-run switch is email only.
- Owner 2026-11-12: the demo campaign is wiped; a new one will be prepared
  for the presentation. The Reports ROI stays and the demo script explains it
  is an extrapolation for the demo.
- Owner 2026-11-12: the untested features are to be validated without
  messaging real people. Autopilot demos and tests run with
  `AGENTS_LINKEDIN_ALLOWLIST` set (on this Mac: Tony's profile only).
- Owner 2026-11-25 (shift 471) replaces the shift-466 scoring rule: scoring
  model 2, a requested criterion a profile does not show counts as neutral
  (50), and a skill missing from a snippet is unknown, not missing (see
  docs/SOURCING.md section 3). A Settings switch can turn the 70 contact-floor
  block into a warning (default: block).

- Owner 2026-11-09 (shift 463/464), ADR 0002 (`docs/adr/0002-agents-runner.md`):
  an `agents` Compose service is allowed (amends ADR 0001). The campaign
  autopilot may queue LinkedIn invitations/messages WITHOUT a click per
  message, from the campaign owner's own paired account, under a standing
  approval the owner signs per campaign. POC goal: "is it possible", owner
  accepts the account risk. Sender = the autopilot owner (the user who
  turned it on); each user pairs their own LinkedIn.
- Owner 2026-11-09: VM POC (B3) = real visible Chrome, one profile per user,
  each user signs in to LinkedIn there themselves. NO session-cookie copy, NO
  proxies / fingerprint changes / random delays (re-confirmed). App and
  agents run on a server; the VM is only for the browsers.
- Owner 2026-11-09: higher AI budget is fine. GDPR for algorithm-decided
  contacts: "later, the project is not ready" (do not block on it).
- Owner 2026-11-09 (shift 462): approving a LinkedIn outreach message is the
  human decision to send it: approval queues it on LinkedIn (no separate
  "manual send" or send click). Still never automatic: nothing queues a
  LinkedIn write without a person's click (approval, Send, Enter).
- Owner 2026-11-06 (shift 456): Apify is retired for good: no sourcing, no
  enrichment, no key or card in Settings. LinkedIn discovery is Claude web
  search over public pages only. Do not reintroduce a vendor scraper without
  the owner asking.
- Owner 2026-11-06 (shift 455): mbe-test merged into mbe-branch (design,
  Pipeline overview, Docker-safe same-origin check).

- Owner 2026-11-06: build and test an internal LinkedIn messaging bridge on
  mbe-branch, knowingly against LinkedIn's terms, on the owner's own account,
  owner accepts the ban risk. Kept consistent with 2026-11-03 "no bot-detection
  evasion": runs in the owner's real browser, no proxy, no headless browser,
  no fingerprint spoofing, no random "human" delays; fixed pacing only
  (40/24 h, 90 s gap, env-tunable). Every send is one human click; nothing
  automated can queue a LinkedIn message, EXCEPT the campaign autopilot of
  ADR 0002 (2026-11-09).
- The existing outreach pipeline stays assisted-manual for LinkedIn
  (`src/lib/linkedin-policy.ts`, `getOutboundChannelPolicy`, guardrail
  prompt unchanged). The bridge is a separate, flag-gated path.
- A LinkedIn inbox is personal: bridge rows are scoped to (workspace, user);
  no workspace-wide view. Disconnect deletes everything synced.
- Owner 2026-11-06 (shift 454): the bridge is candidate-centred. Only
  conversations with sourced candidates are shown and kept in full; no
  general inbox page. One LinkedIn account per ARIA user. Invitations are a
  click on the candidate (note optional), never automatic. Profile reads are
  on first look, on click, and daily for pending invitations only.
- Owner 2026-11-03: the Docker stack targets a Mac; do not spend effort on Windows-specific Docker issues.
- Owner 2026-11-03: Vercel is dropped; the app will be self-hosted later
  (target not chosen). Merging into vercel-demo is no longer a goal.
- Owner 2026-11-03: no local LLM / Ollama for now; AI stays on the Anthropic key.
- Owner 2026-11-03: Kong replaced by Caddy as the API gateway.
- Owner 2026-11-03: no stealth scraping or bot-detection evasion; LinkedIn
  discovery without Apify goes through Claude's web search on public indexed
  pages (`WebSearch` source).
- Owner 2026-11-03: no "hermes" in the code (product is Aria).
- All AI runs on Claude via one Anthropic key, within 20-30 EUR/month; GDPR
  validated by the owner (2026-10-30).
- Model per task: Haiku for classify/extract, Sonnet for chat, outreach and
  sourcing, Opus only by explicit choice.
- Browser missions (Run Aria, Triage inbox, follow-ups) still run client-side
  on store actions; the campaign autopilot runs server-side (ADR 0002).
- Sourcing spends only an admin vault key; the env/.secret key serves chat and
  local dev. Deterministic fallbacks everywhere; human approval before any send.
- UX: English UI ("Talent pool"), one /100 score, no personal credit (Mantu
  Group mention), Carlito self-hosted, nav per audit §4 with one "New campaign".
- Careers stays outside the workspace store provider (test-enforced); demo
  roles come from the API, not the browser store.
- Tutorial never opens on its own (owner, 2026-11-02). Contact basis can be
  recorded on synthetic demo profiles (owner, 2026-11-02).

## Watch out

- `ODOO_ENABLED` (`src/lib/integrations/odoo/feature.ts`) is read at request
  time: restart the app after changing it, no rebuild. Off: 404
  `{code: "odoo_disabled"}` from `requireOdooUser` (all 8 routes), bare 404
  from the webhook, Settings section 21 hidden (`hiddenSections` in the
  settings accordion). The admin erasure route still erases the Odoo
  applicant ARIA created, switch on or off (deliberate). New Odoo routes must
  go through `requireOdooUser` or check `odooEnabled()` themselves.
- `tests/odoo-integration.mts` sets `process.env.ODOO_ENABLED = "true"` before
  its route imports; the disabled test turns it off and back on.
- :3010 override = `docker-compose.3010.local.yml` (repo root, gitignored,
  machine-local; the old /private/tmp copy is stale). Because of its
  `env_file: !reset []`, any flag meant for :3010 goes in this file, not
  `.env.local`. Apply with
  `API_PORT=54331 APP_PORT=3010 DB_HOST_PORT=54332 docker compose -p aria-odoo-e2e -f docker-compose.yml -f docker-compose.3010.local.yml up -d --no-deps --no-build app`
  (in zsh, do not put the compose command in a variable: no word splitting).
  A bare `docker run` of the app image needs the build's
  `NEXT_PUBLIC_*` values and `ARIA_LOCAL_DEMO=true`
  (`scripts/container-runtime.mjs`).

- Any workspace migration must leave erasure tombstones byte-identical
  (`isCandidateErasureTombstone`): the DB trigger rejects the whole save
  otherwise, and the app shows "Changes are not saved".
- Scoring model 2 raised scores: the autopilot (min 70 by default) can now
  pick unverified profiles that show every required skill. Its threshold is
  per campaign (campaign page, Autopilot card).

- Store background refresh (shift 470): `pullRemoteWorkspace` in
  `src/lib/store.ts` replaces local state with a newer server version only
  when no save is queued/in flight and nothing changed during the load. Any
  server route that writes workspace_state can dispatch
  `WORKSPACE_PULL_EVENT` on the client to make tabs follow at once.
- Odoo: stage changes must stay server-side (sync.ts); do not reintroduce a
  browser-side `setCandidateStage` from Odoo data (duplicate notes).
- Odoo webhook route is public (`/api/webhooks/*` bypasses the proxy auth):
  keep the "same answer for unknown token" and "read back from Odoo" rules.
- Odoo tests: `tests/odoo-integration.mts` mocks `server-only` and
  `after-response.ts`; its fake Query keeps `singleRow` (a field named
  `single` would shadow the `single()` method).

- Odoo (branch `odoo`): never rebuild `aria-sourcing-app:local` for a test
  stack (the owner's agents service uses that tag with pull_policy never);
  use another project name, image tag and `env_file: !reset []`.
- Odoo: the hand-off route trusts the server copy of the candidate, not the
  browser, but does not check that a confidential profile was revealed (the
  drawer hides the button while masked). Follow-up 05.
- Odoo: the campaign strip moves candidates' stages on page open for users
  with `source`; Odoo outcomes override ARIA's own stage (by design, ADR 0003).
- Odoo: changing the Odoo address or database in Settings clears every
  campaign/applicant link (ids belong to the old database).
- `tests/odoo-integration.mts` replaces global fetch with an in-memory Odoo
  and restores it in its last test; keep that test last.

- Remove or empty `AGENTS_LINKEDIN_ALLOWLIST` in `.env.local` (and restart
  the app) before any real autopilot use beyond the demo; set but invalid
  means the agent contacts nobody.
- Manual approvals in Outreach are not restricted by the allowlist: in the
  demo, approve only Tony's message.

- The verify-profile form shows only after "Reveal contact (logged)" on a
  confidential candidate (`!masked` gate in the drawer): rehearse it.
- The locked guardrail text in settings ("never automate LinkedIn DMs ...
  assisted-manual copy/paste") predates the bridge; the decision says the
  guardrail prompt stays unchanged, so it was left as is.

- `.env.local` on this Mac now has `AGENTS_ENABLED=true` (added shift 464).
  The runner ticks every minute but nothing runs until someone turns on an
  autopilot. Turning one on in the owner's workspace WILL contact real
  people from the owner's LinkedIn when his extension is running.
- `linkedin-e2e@bridge-e2e.test`: its password was reset in shift 464 (GoTrue
  admin API, local sample service key) for the agents e2e; set a new one the
  same way when needed. Its workspace was restored after the test
  (campaign back to Interviewing, Linus Sourced, GitHub additions removed,
  agent rows and the simulated bridge account deleted). Its sourcing job and
  provider receipt rows remain.
- Do not pass a short `ARIA_RELEASE_SHA` to `docker compose build`: the
  metadata script rejects it; leave it unset.
- The app image is now tagged `aria-sourcing-app:local` and shared by the
  `agents` service (`pull_policy: never`).
- Agents spend the shared AI caps (`AI_MONTHLY_BUDGET_USD`, default 30;
  `AI_DAILY_BUDGET_USD`, default 6). Raise them in `.env.local` for longer runs.
- `tests/store-contracts.mts` pins the store action count (118): removing or
  adding an action updates it.
- `tests/sourcing-provider-egress-structure.mts` pins the probe allowlist:
  only `provider-egress.ts` and `src/app/api/source/route.ts` may use
  `clearProviderProbe`.
- `git rm` stages deletions immediately: a later "small" commit picks them
  up. Check `git diff --cached --stat` before every commit.
- eslint treats any function named `use...` as a React hook, test helpers
  included.

- Pipeline counts read the live candidate stage, not campaign.metrics (which
  are high-water marks and never go down). (from mbe-test)
- The candidate drawer also shows the older "Draft LinkedIn message" button
  (assisted-manual outreach queue): it is not the bridge.
- The stack on this Mac holds the owner's REAL LinkedIn data (admin@aria.local).
  Never run a test that calls `DELETE /api/linkedin/account` as that user;
  e2e runs use `linkedin-e2e@bridge-e2e.test` (own workspace, left in the
  local DB, bridge data deleted after each run).
- `/api/linkedin/stream` holds the connection open: Playwright `networkidle`
  never fires on `/linkedin`; wait for `load` instead.
- Codex audit focus for this shift: `src/app/api/linkedin/stream/route.ts`,
  `extensions/linkedin-bridge/background.js` handleMessage (origin checks for
  pair/live/nudge), and the earlier ones: `src/app/api/linkedin/bridge/result/route.ts`
  (every echoed ref re-checked against the account), outbox state machine
  (queued -> resolving -> queued -> sending -> sent|failed|unknown; an
  unconfirmed send becomes `unknown` and is never retried), the extension
  allowlist (`extensions/linkedin-bridge/allowlist.js`).
- `extensions/linkedin-bridge/package.json` (`"type": "module"`) exists only
  so Node tests can import the extension modules; Chrome ignores it.
- The extension folder is excluded from the Docker build context (`.dockerignore`).
- Storing candidates' LinkedIn messages is new personal-data processing;
  the 2026-10-30 GDPR validation did not cover it.
- `_relay/codex-findings.md` keeps open findings only: when closing one, move
  it to the archive file of closed findings.
- The bootstrap job now depends on the gateway: a gateway regression shows up as a failed supabase-bootstrap, not as an unhealthy app.
- `getClaims()` falls back to `getUser()` with the HS256 secret used here.
- Store hooks: a `useSlice` selector must return a stable reference. Build
  arrays with `useMemo` on the slice, and use the module-level `NO_ITEMS`.
- `tests/module-boundaries.mts` rejects import cycles, type-only ones included.
- `tests/motion-foundation.mts` greps `providers.tsx` for "framer-motion",
  comments included.
- Several files use CRLF line endings: multi-line `perl`/`sed` edits silently
  miss on them; use the Edit tool.
- `.next/types` keeps stale routes after a page moves: `npx next typegen`.
- Browser missions stop when the tab closes; the autopilot does not (server).
- Under tsx a module can load twice; use `isAgentTimeout`, not `instanceof`.
