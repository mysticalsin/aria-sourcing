---
project: MSourcing / ARIA
shift: 484
agent: claude-code
updated: 2026-12-10
status: team-poc-hardening-shipped
---

# Handoff - Shift 484

## Current state

- Branch `mbe-branch`, pushed to origin. Shift-484 commits (oldest first):
  `ae4ed4e3` merge on save conflict + per-browser campaign pick,
  `e968dcd9` gzip saves / 24 MB ceiling, `25ae8ef9` Anthropic 429/529/503
  retry, `7c682637` per-person rate limits behind one office address,
  `47eae55f` invitation links on the shared address, `bdcdb1df` migration
  0017 (hourly workspace snapshots), `bd7213f9` POC runbook + preflight,
  `317351c7` README redesign, then this baton.
- Gate green in `aria-gate:local` (node 22) at `317351c7`: typecheck 0,
  typecheck:tests 0, npm test 0 (real exit codes). Lint clean on the
  changed files. `next build` passed in the :3010 image build.
- :3010 rebuilt from these commits (`aria-odoo-e2e-app:local`), migration
  0017 applied by a supabase-bootstrap rerun (17 migrations), app + agents
  restarted, `/api/ready` 200 with `0017_workspace_state_history.sql`.
  The owner's workspace now gets hourly snapshots on save.
- Owner ask 2026-12-10: "optimise ARIA so the POC with 8 users runs very
  well, anticipate usage problems; redo the README in the app's colours on
  the GitHub branch". Runbook: `docs/runbooks/poc-8-users.md`.

## Done this shift

- Found and measured (on :3010, rolled back): the team shares ONE
  workspace JSON per email domain; a save conflict dropped the local edit;
  `activeCampaignId` was shared (a teammate's campaign switch moved
  everyone's); saves refused above 8 MB (~3,000 candidates at 2.6 kB);
  one save with all triggers = 130 ms at 1,000 candidates, 330 ms at
  3,000; no retry on Anthropic 429/529; IP-only rate limits on approve,
  send, revoke, suppress, source, intake; default AI caps $6/day, $30/month
  (about 15 LinkedIn searches a day for the whole server).
- `src/lib/workspace-merge.ts` + store wiring: three-way merge (synced base,
  ours, theirs), per-id entity lists, field-level, deletion wins, tombstones
  taken whole, string sets; authoritative commits retry 3 times; the merged
  state is saved again. Campaign pick per browser (localStorage
  `aria:active-campaign:<workspaceId>`), a pick alone is not saved.
- Real-browser proof on :3010 (throwaway users alice/bob@poc-merge.test in
  their own workspace, synthetic seed, deleted after): Bob's stale save got
  a conflict, merged, saved; both stage edits in the database; Alice's
  upload was gzip; one history snapshot captured.
- Retry helper `src/lib/ai/anthropic-retry.ts` on the 4 Anthropic call
  sites; `SHARED_ADDRESS_TEAM` + `checkUserRateLimit` in rate-limit.ts;
  `invitationOrigin()` in users/model.ts; migration 0017; preflight
  `scripts/poc-preflight.mjs`; tests workspace-merge, workspace-save-encoding,
  anthropic-retry (+ rate-limit, users-admin additions).
- README rebuilt in the brand (banner + flow PNG rendered from HTML with
  Carlito and the M mark, `docs/readme/`), six new screenshots from the
  synthetic demo (`docs/screenshots/`), the four stale November shots removed.

## Blockers

- None.

## Next steps

0. Shift 484 (team POC):
   a. Owner: decide the POC AI budget and set it where the POC runs
      (`.env.app` or `docker-compose.3010.local.yml`): suggested
      `AI_DAILY_BUDGET_USD=20`, `AI_MONTHLY_BUDGET_USD=300`, the same hard
      limit on the Anthropic workspace, about $40/month per person on the
      Users page. :3010 today: daily 20, monthly 30 (default) = blocks a team
      in a few days. Run `node scripts/poc-preflight.mjs --users 8 ...`.
   b. Owner/IT: where the POC runs (one HTTPS address for 8 people:
      `ARIA_APP_URL`; behind a proxy set `TRUSTED_PROXY_HOPS`), plus
      `GITHUB_TOKEN` and `STACKEXCHANGE_KEY`. Check the Anthropic org's rate
      limits (input tokens per minute) for 8 people searching together.
   c. Owner: reload open :3010 tabs once (new client bundle).
   d. Codex: adversarial review of ae4ed4e3 (merge: deletion-vs-edit, order
      of additions, tombstones, base tracking after save/pull/conflict,
      authoritative-commit retry loop), e968dcd9 (gzip route, zip bomb cap),
      25ae8ef9 (retry statuses, budgets, abort), 7c682637, bdcdb1df (history
      privileges, erasure wipe, retention).
   e. Owner/DPO: confirm the 14-day snapshot retention of workspace data
      (erasure wipes a workspace's snapshots). Drop or shorten it in a new
      migration if not accepted.
   f. After the POC: move candidates out of the shared JSON into their own
      table (the document still grows with every candidate; 24 MB is about
      9,000). Out of scope for the POC.

0z. Shift 483 (AI cost):
   a. Owner: read `.scratch/ai-cost-optimization/spec.md`; decide what
      "a sourced candidate" means for the company figure (every valid
      profile, ~$56 per 10K, or role-shown only, ~$176 per 10K).
   b. Measure what is still estimated: duplicates when one campaign runs
      many times (reserve + rotating search plan), and how many "to verify"
      reserve profiles the extension's full read confirms.
   c. Before any 10K-scale run: raise `AI_MONTHLY_BUDGET_USD` (default 30)
      and `AI_DAILY_BUDGET_USD` (default 6, about 15 runs a day) in the
      :3010 override, and the Anthropic workspace spend limit.
   d. Optional, not done (owner approved items 1-2 only): Message Batches
      for autopilot first-contact drafts (they wait for approval anyway),
      -50% on ~$0.0046 a draft.
   e. Codex: adversarial review of cefb8eae (reserve: retention on the
      latest run only, never in publicSourcingJob, erased identities still
      blocked at finish, dropOlderReserves read-modify-write).

0b. Shift 482 (launch video):
   a. Owner: watch both cuts in `var/launch-video/`; read NOTES.md
      ("What is real, what is placeholder"): temp synthetic VO, synthesized
      music, motion graphics in place of filmed people, blurred real
      candidates (legal/DPO check before publishing).
   b. Owner: Outreach > the one awaiting draft: Reject it unless he really
      wants to contact that person.
   c. Optional: a pro VO read from `vo-script.txt`, then re-mux (audio only:
      `source/audio/mix.py` with the new VO wavs, same timecodes).
0c. Shift 481:
   a. Owner: reload open :3010 tabs once (the old browser client is gone);
      sign in again if asked. The extension pairing is unaffected.
   b. Codex: adversarial review of 2b2307c8, cf6b4fe3, 81b4d29c
      (priorities: /api/workspace PUT authz and size, /api/auth/password
      throttling, proxy CSP on every page path, webhook replay window).
   c. Still per process (documented): AI spend ledger, autopilot tick lock.
      One app replica until they move to Postgres.
0d. Shift 480 (deployment/security), still open:
   a. Watch the first CI run of job "Deployment stack" on GitHub (it builds
      the three images on ubuntu-24.04; the local check ran on OrbStack).
   b. Codex: adversarial review of 632e6f80 and a33a5499
      (`_relay/codex-findings.md`): signout cross-site rule, redirectOrigin,
      sourcing-agent local-provider gate, docker-compose.prod.yml secrets and
      hardening, run.sh production profile.
   c. Fixed in shift 481: CSP inline scripts, JS-readable session, per-
      process rate limits, webhook replay. Still reviewed and left: Odoo address
      check reaches private hosts (admin only), some provider error text
      returned to admins, /api/ready shows the release SHA, extension
      `optional_host_permissions: https://*/*`.
   d. Owner: the 3 credential findings in codex-findings (ElevenLabs, Fly,
      GitHub CLI) need revocation proof before the audit; the Fly incident
      file still says `open-containment`.
   e. Owner/IT: pick the deployment target; give the pipeline team
      DEPLOYMENT.md. One app image per environment (NEXT_PUBLIC_* baked).
1. Owner: on :3010 as admin, open **Autopilot** (menu Recruit), turn it on
   for the workspace, then on a campaign in Sourcing/Outreach "Set up
   autopilot" (prepare mode, weekdays 08:00). With the Anthropic key it
   searches LinkedIn via web search (AI quota) and drafts with Claude; the
   drafts wait in Outreach. Automatic sending stays off unless he allows it
   (then only the allowlisted profile is contacted automatically on :3010).
2. Re-run the gate in the container `aria-gate:local` (node 22) at HEAD.
3. Codex: adversarial review of d70fc286 (`_relay/codex-findings.md`),
   priorities: kill switch / unwanted LinkedIn writes, runner stalls, authz.
4. Autopilot follow-ups: GitHub-only campaigns never get drafts (GitHub
   profiles rarely have a LinkedIn URL; drafts are LinkedIn only) -> email
   drafts or LinkedIn lookup by name; GitHub queries do not rotate between
   runs (second run "0 new"); manager email digest (`.scratch/autonomous-agents/issues/08`);
   multi-instance safety (tick `busy` flag is per process) before Azure.
5. Carried over from shift 478:
1. Owner: on :3010 as admin, open **Users**: add a teammate, send the link
   (Copy message), set quotas. Reload the extension (v0.5.3).
2. Microsoft SSO is not enabled on :3010: before turning it on anywhere,
   check that the first Microsoft sign-in of an invited (pre-created) user
   links to the existing account now that sign-up is off (someone not added
   lands on /login with "Ask an ARIA admin to add you").
3. Send invitations by email (SMTP / Microsoft Graph): the server builds the
   link with `invitationLink(publicAppUrl(), token)`; today the admin's
   browser builds it from `window.location.origin`.
4. Users page follow-ups: disable / remove an active user; password reset
   for an active user (by email, never a link the admin sees).
5. Extension without Developer mode: Chrome Web Store (unlisted) or IT
   force-install policy (`ExtensionInstallForcelist`).
6. Carried over from shift 477 (unchanged):


0. Owner: reload the extension (v0.5.2: reads queued for real (the run-id
   bug), profile photos, live scan progress; v0.5.1: reads 10 s apart, chained, about
   15-20 s a profile; owner "a minute a candidate is far too long"), launch
   a scan on the campaign with
   "Then read each profile in full with my LinkedIn" ticked, keep Chrome
   open with LinkedIn signed in; the run panel shows the reads. Check a
   few candidates' Work history and scores. Migration 0012 is applied on
   :3010 (supabase-bootstrap rerun, ok).
1. Owner: reload the extension (chrome://extensions, v0.4.2), open a
   LinkedIn profile, popup -> "Add to ARIA". First real-page check: the
   candidate should show a Work history with titles and dates. If lines
   are missing (LinkedIn markup changed), capture the popup's message and
   the page's section layout; the reader falls back to the page text.
2. Many "Role to verify" profiles (72/93 at limit 100): the extension is the
   way to check them one by one; a lower limit keeps the confirmed ones.
2. Owner decision: "Add the LinkedIn profile I am looking at" from the
   extension (`.scratch/presentation-polish/issues/02-linkedin-clip-from-browser.md`).
3. Malt and other free sources (`issues/04`); before Azure scale-out
   `issues/03-azure-scale-out.md`.
4. Carried over: Chrome extension address -> http://localhost:3010; ADR 0003
   review, DPO on the Odoo erasure rule, IT prerequisites.
5. My account follow-ups (aria-sourcing-ad): a personal LinkedIn sign-off
   from the job title (drafts sign with the seat signature today, email
   only); an admin may want to edit a teammate's job title from Users.

## Decisions made (don't relitigate)

- Agent choices within the owner's 2026-12-10 POC ask (shift 484): on a
  save conflict the browser merges instead of reloading (same field: ours
  wins; deletion wins over an edit, with an activity notice); the selected
  campaign is per browser and never saved alone; save ceiling 24 MB
  gzip-inflated; Anthropic 429/503/529 retried (never 500, never a broken
  stream); address-only rate-limit buckets sized x10 for a team with the
  route's own limit per signed-in person; password sign-in 30/min per
  address (account limit unchanged); workspace snapshots hourly, 14 days,
  operator-only, wiped on erasure. Default AI caps NOT changed in code
  (money is the owner's call).

- Owner 2026-12-10 (shift 483): cut AI cost while keeping sourcing quality;
  approved the reserve + the cache lever and a ~$8 bench. Measured verdicts
  (`.scratch/ai-cost-optimization/spec.md`): LinkedIn web search stays on
  Sonnet 5.5, effort medium, no prompt caching, web_search_20250305. Haiku
  and dynamic filtering lose the quoted experience/place lines that the
  role and area checks need. Re-measure with the bench before changing.
- Agent choice (shift 483): the reserve keeps the minimisation rule of
  excluded profiles: one copy, on the campaign's latest run that searched,
  server-only, 30 days, 250 max; reserve-only runs pay no search and take no
  provider quota receipt.

- Owner 2026-12-10 (shift 482): launch video rules: at least half real
  ARIA footage, only features that exist, no invented numbers (each number
  in var/launch-video/NOTES.md with its source). Agent choices: candidates
  are blurred (real people, no consent); nothing is sent during recording
  (approve buttons are hovered, never clicked); "in parallel" not claimed
  for a run (its steps are sequential), the label is "specialized agents".

- Shift 480 design choices (agent, within the owner's 2026-12-09 ask):
  `docker-compose.yml` stays the local demo (sample keys, loopback, mounts
  migrations); deployments use `docker-compose.prod.yml` with a generated
  `.env` and no secret defaults. Both build the same three images (app,
  bootstrap, gateway). Two public origins (app and API) in a deployment.
  The first admin of a deployment is created once and never re-promoted.

- Owner 2026-12-08: each person manages their own account (/account):
  name, job title, photo, password, sessions; they see their AI quota but
  only an admin changes it (Users page). Email changes stay with admins.

- Owner 2026-12-08 (shift 479): admins turn Autopilot on/off for the whole
  workspace. Agent choices within the ask (`.scratch/autopilot-product/spec.md`
  section 4): the workspace switch and "allow automatic sending" are OFF by
  default; default mode "Find and prepare messages" (drafts for approval;
  approving sends, owner 2026-11-09); automatic mode needs the admin's
  permission + paired LinkedIn + consent and falls back to approval when it
  cannot send; AGENTS_LINKEDIN_ALLOWLIST limits automatic contacts only
  (drafts for approval are not limited); schedules at an hour of the
  owner's time zone, turning on runs once at once; first touch only.


- Owner 2026-12-08 (shift 478): self sign-up is off; for now every account
  goes through an admin (Users page). Do not reopen `GOTRUE_DISABLE_SIGNUP`
  or `enable_signup` without him.

- Owner 2026-12-08 (shift 478): several admin accounts and user accounts;
  a Users page where admins see each user's AI spend, candidates sourced and
  outreach, and change each user's AI quota on the fly; admins create users
  and hand them an invitation link (copy-paste now, email later), the
  invitee sets their own password; the Chrome extension installs from the
  app; non-Chrome browsers get a warning that some features will not work.
- Shift 478 design choices (agent, within that ask; `.scratch/users-admin/spec.md`):
  roles stay admin / member / viewer, the last admin of a workspace cannot
  be demoted (serialized in SQL). Quota = monthly USD per user, no row = no
  personal limit (workspace caps still apply), checked before every Claude
  call made for that user, an unreadable quota blocks the call. Per-user
  activity comes from server tables only (sourcing jobs' actor, the user's
  LinkedIn bridge account), never from the shared workspace JSON. Invitation
  links are ARIA's own tokens (SHA-256 stored, single use, 7 days, a new
  link revokes the old), made only for someone who never signed in (no
  takeover of an active account and its LinkedIn pairing); cancelling deletes
  the never-used account. The extension zip is built per request, set to the
  address the browser used; plain http other than localhost is refused.

- Owner 2026-12-04 (shift 476): on :3010, campaigns and sourced candidates
  wiped (done; backup below), then a campaign built from his own LinkedIn
  profile to prove the sourcing can find him; up to $5 of Anthropic spend
  for that test (one-off, $4.54 used). Done: found.
- Owner 2026-12-07 (shift 477): no "Reveal contact (logged)" click to make,
  above all with the extension: under confidentiality mode a profile opens
  revealed when the user's LinkedIn extension is paired or the workspace
  setting "Reveal on open" is on; each reveal is still logged
  (`revealsOnOpen`, src/lib/confidential.ts). Off for erased people.
- Owner 2026-12-07 (shift 477): full reads are transparent and part of the
  scan: no option, no button; one progress for searches then reads.
- Owner 2026-12-07 (shift 477): "the scan uses the extension to get as much
  information as possible and score the candidates at best". Extends the
  2026-11-06 read rule: after a scan (opt-in box, checked by default when
  paired), the scanning user's extension reads each LinkedIn profile found
  in full, one a minute, under the daily profile-view cap shared with
  lookups (80), never next to a send. Accepted: each read is a profile view
  from the user's account.
- Owner 2026-12-07 (shift 477): validation runs, $3 max in all; then "clear
  the data, run a second one, same test: find me with a brief matching my
  profile" (done: wiped, re-created, not found; $1.04 used).
- Owner 2026-12-07 (shift 477): no targeting by company (the target
  companies field and searches are gone); sourcing reads candidates' past
  experience instead. Do not bring company searches back without him.
- Shift 477 design choices (agent): a past job in the role keeps a person,
  marked "Past role: ..." (no recency cut-off: the recruiter sees the dates);
  years read from a page are lower bounds, scored only when they settle the
  brief's band, never written to `yearsExperience`; internships never count
  as time in the role.
- Shift 476 design choices (agent): LinkedIn "Name - Company" results with no
  job shown are kept only on search evidence (an exact title+place search or
  two role searches) and marked "Role to verify"; they rank after confirmed
  profiles. The latest run of a campaign lists the people it left out (name,
  link, reason), forgotten when the next run starts.

- Owner 2026-12-04 (shift 475): presentation of ARIA in about three weeks;
  six asks tracked in `.scratch/presentation-polish/spec.md` (Azure prep,
  LinkedIn sourcing quality and location, free sources, proactive brief,
  UX, no Odoo mentions when not used).
- Shift 475 design choices (agent, within the owner's asks): a LinkedIn,
  GitHub or Stack Overflow profile whose stated place or LinkedIn country
  page is outside the brief's search area is SKIPPED with a reason; no
  place shown = kept (neutral score); a profile added by name is never
  refused for its place. Default radius 40 km on-site, 50 km hybrid or
  unspecified; the campaign can set 25-200 km or the whole country.
  Brief insights never change the brief without a click. Odoo shows on a
  campaign only when it is linked to an Odoo job (linking in Settings >
  Odoo or "Import from Odoo").

- Owner 2026-12-03 (shift 474): LinkedIn sourcing puts people looking for a
  job first ("still write to the others"). Job-seeking is a ranking signal,
  NOT a score change and NOT a filter: the match score, the 70 floor and the
  autopilot minimum are unchanged. LinkedIn results that do not show the role
  (lead-relevance.ts) are skipped with a reason (docs/SOURCING.md section 2,
  "LinkedIn result quality and job seekers").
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

- Store: `syncedBaseRef` must be the exact state the server version holds
  as this tab shaped it (set on hydrate, successful save = the sent
  snapshot, pull, conflict = the prepared team version). A new path that
  installs server state must set it too, or the next merge treats the
  difference as local edits and can revert teammates' changes.
- `tests/workspace-runtime-safety.mts` and `tests/live-role-authority.mts`
  grep store.ts: commitPersisted keeps `let next` and
  `markRemoteSaveFailed(pending, next)`.
- `/api/workspace` PUT accepts `Content-Encoding: gzip` only (or none);
  route files must not export constants (Next route export check).
- Migration 0017's trigger runs on every workspace_state update (counts
  tombstones in old and new: O(candidates)). Restoring a snapshot is SQL in
  the runbook; browsers merge their unsaved edits onto the restored version.
- Demo-mode screenshots recipe: `git worktree add --detach <scratch>/wt HEAD`
  (no .env.local there = demo mode), `next dev -p 3020 -H 127.0.0.1` in
  `aria-gate:local` with `--network host` and the gate node_modules volume,
  Playwright from `aria-demo:local --network host`; skip the tour, click
  "Hide this warning" (Chromium), hide `nextjs-portal`.

- Reserve: profiles beyond a run's number are no longer "excluded" (step
  `reserved` count instead). The run keeps role-shown profiles first, so the
  reserve is mostly "to verify". Erased identities are blocked when a
  reserve profile is added (finish RPC), but the reserve itself is not
  scrubbed by erasure (same as excludedProfiles today).
- `scripts/bench-web-search.mts` spends real money: never in the gate. The
  key is decrypted inside the gate container from inherited env vars
  (`ENC_SECRET`, `DATA_ENCRYPTION_KEY`), never on the command line.

- Scripted logins on :3010 hit the shared rate limit (10 password logins
  per account per 15 min, HTTP 429 on /api/auth/password). Recorder v2 saves
  the session (`storageState`) and logs in once.
- Headless capture without a GPU: CSS `filter: blur` on many elements and
  in-page scrolling of heavy pages drop the screencast to 4-12 fps. v2 masks
  with text-shadow (cheap), records a tall viewport (1600x2400) so pages never
  scroll, and does the scrolling as camera moves in the compositor.
- An init script runs before `document.documentElement` exists; touching it
  there throws and silently disables the whole script (it hid the privacy
  masking in one take, caught by the recorder's audit and discarded).
- CDP `Page.startScreencast` in headless Chromium sends CSS-pixel frames
  (1600x900 for a 1600x900 viewport at deviceScaleFactor 2.4). Launch
  Chromium with `--force-device-scale-factor=<dsf>` to get device pixels.
- The recorder's privacy blur only knows the campaign's candidates: the run
  panel's "Why N profiles were left out" list shows excluded people's real
  names unblurred. Keep it closed in any recording (the video does).
- Creating a campaign with the same title + hiring manager email opens a
  "Possible duplicate campaign" dialog (by design); scripts that click
  "Create campaign" twice hang on it.
- Opening a LinkedIn candidate's drawer with the extension paired queues a
  fresh full read; a profile without dated jobs queues a second read of its
  experience page. 20 profiles took 32 page reads (about 20 s each).
- Shift 481: the browser has NO Supabase client. New browser data access
  goes through an app route using `sessionClient()` /
  `refuseCrossSiteMutation()` (src/lib/supabase/session-route.ts);
  tests/session-cookie-hardening.mts fails if a "use client" module
  imports @supabase/ssr or supabase-js.
- Every page renders per request (nonce CSP). A page made static again,
  or an inline `<script>` without the nonce, breaks under the CSP; Next
  stamps its own scripts from the request's CSP header (proxy sets it on
  `req.headers`, so the gate must return `NextResponse.next({ request: req })`).
- `checkRateLimit` is async: always `await` it. It uses Postgres only when
  NODE_ENV=production (or RATE_LIMIT_STORE=postgres) with the service key;
  tests and `next dev` use memory.
- In zsh, `git reset -- $VARS` with an unquoted multi-path variable does
  not split: name paths explicitly. And never put `git commit` after `;`
  in a chain whose staging can fail.

- Shift 480: tests that need a separate rate-limit bucket per request send
  `x-forwarded-for` (x-real-ip is ignored unless TRUST_X_REAL_IP=true).
- Route handlers must build redirects with `redirectOrigin(req.url)`
  (src/lib/server/public-url.ts), never on req.url: in the container it is
  http://0.0.0.0:3000. Middleware (proxy.ts) redirects are fine (relative).
- The caddy binary carries a file capability; under `cap_drop: ALL` it
  cannot exec ("operation not permitted") unless the image strips it
  (`setcap -r`, docker/gateway/Dockerfile).
- The Caddyfile is baked into the gateway image now: after editing it, `up
  --build` (also on :3010). Migrations are baked into the bootstrap image;
  the local compose still mounts `supabase/migrations` over them.
- Next page files may export only Next's names: put helpers in src/lib
  (safeRedirect lives in src/lib/safe-redirect.ts).

- My account: a GoTrue admin password update (`updateUserById({password})`)
  ends EVERY session of that user, the caller's included; the account page
  signs the browser back in with the new password right after
  (`account-page.tsx` SecurityCard). The invitation page is unaffected (no
  session yet). Photo versions: PostgREST returns `...+00:00` where the
  upload answered `...Z`: compare `Date.parse`, never the strings.
- A brand-new account sees the "Welcome to Aria" tour on its first Home
  load: Playwright scripts click its Skip before using the top bar.

- Autopilot (shift 479): every agent route and the tick need migration
  0014 (`agent_workspace_policies`, `agent_runner_status`, new columns;
  `contact_enabled` and `source_every_hours` were dropped). A new outbox
  path for the agent must go through `agentMayQueue` (policy + approval +
  delegation); `tests/linkedin-bridge.mts` greps it.
- Autopilot needs the `agents` service running, not only AGENTS_ENABLED:
  the pages say "Agents service not checking in" after 5 minutes.
- The Autopilot page and card read the whole workspace_state on each GET
  (polled every 30 s while visible).
- Host node exists at /opt/homebrew/bin/node (v26; engines says 22.x) and
  the host now has node_modules (`npm ci`, gitignored, not seen by the gate
  container which mounts its own volume). Handy when Docker is down.
- Two Claude sessions shared this worktree on 2026-12-08: migrations were
  renumbered by agreement (0014 autopilot, 0015 account); commit only your
  own files (`git apply --cached` for shared files like nav.ts).


- Users page / quotas (shift 478): every Claude call for a signed-in user
  now reads `ai_user_spend` first. Without migration 0013 that read fails
  and the call is refused ("Your AI quota could not be checked"): apply
  migrations (supabase-bootstrap) with any image carrying this code.
- A new Claude call site must use `aiSpendGate(actor)` and
  `recordAiSpend({ ..., actor })` (src/lib/ai/spend.ts), not
  `aiBudgetStatus` / `recordAiUsage`; tests/ai-user-quota.mts greps the
  known sites. `spend.ts` must not import "server-only" (tool-loop.ts
  imports it and tests/mcp-tool-loop.mts loads it unmocked).
- On this stack `auth.users` is visible only to `supabase_admin`
  (`psql -U supabase_admin`); as `postgres` a select or delete silently sees
  0 rows.
- Extension download: the image must carry `extensions/linkedin-bridge`
  (Dockerfile COPY + `.dockerignore` exception, `package.json` left out).
  `config.js` must keep the exact line
  `export const DEFAULT_ARIA_URL = "...";` (package.ts rewrites it; the
  build of the zip throws otherwise). An https ARIA is added to the zip's
  `host_permissions` only; its page script is registered at runtime by
  background.js (`syncAriaContentScript`), never in the static
  content_scripts (it would run twice).
- Invitation links are built in the admin's browser
  (`window.location.origin`): an admin on http://localhost hands out a
  localhost link. Behind ngrok, open ARIA on the ngrok address first.
- E2E recipe used this shift: create a throwaway admin on :3010 through the
  GoTrue admin API (`POST localhost:54331/auth/v1/admin/users`,
  `email_confirm: true`, local sample service key from docker-compose.yml;
  public sign-up is off) with a domain other than aria.local (own
  workspace, admin on first load), run Playwright from `aria-demo:local`,
  then delete the throwaway users and workspace as supabase_admin.
- `Button size="icon"`: the icon goes in `leftIcon`; children are shown only
  when there is no leftIcon (fixed this shift: several trash and "More"
  buttons were blank). The users table renders the desktop table and the
  phone cards both (one hidden by CSS): Playwright text locators match twice.


- Full profile reads: the reader runs in a background (pinned) tab. Chrome
  throttles hidden tabs; LinkedIn may draw fewer sections there than in a
  visible tab. If reads come back with 0 jobs, the profile-read rows say so
  (`error` "No job with dates on the page."): check one by hand with the
  popup's Add first.

- A browser load migrates the workspace in memory but does not save it
  (skipNextPersist): the stored version moves on the next change. To have
  stored scores follow a scoring change at once, run normalizeWorkspaceState
  on the stored state and write it back with an updated_at guard (done for
  model 3 on :3010).
- The extension's page reader is checked on fixtures in Chromium, not on a
  real signed-in page by an agent: if a real page reads badly again, the
  popup now shows the read summary (lines, sections, jobs).

- `candidate_erasure_tombstone_exists` and the other erasure functions are
  EXECUTE for postgres only: service-role code cannot call them over
  PostgREST. The workspace_state trigger (SECURITY DEFINER) is the guard;
  `WorkspaceSaveError` / `isErasureRefusal` (agents/server/workspace-errors.ts)
  read its refusal. A service-role candidate insert through all triggers was
  checked on :3010 (rolled back).
- The owner's public page (signed out) lists 14 jobs; only the first shows
  an employer (Mantu), none shows a title or dates; no headline. His public
  profile visibility hides them; signed in, everything shows.

- Experience reading (`experience-evidence.ts`) depends on how LinkedIn's
  public page prints jobs ("<Company> Graphic <Title> <Company> <dates>
  <length> <place>", FR "janv. 2016 - aujourd’hui · 8 ans 11 mois"). Only
  three saved shift-476 texts had dated jobs; the new prompt has not run
  live yet. If a live run shows other shapes, add them as test cases first.
- "Present" on a page is when the search engine read it: a current job's
  end is its shown length, not today (else years are overstated).
- `Candidate.experienceShown` is new: carried by `candidateFromPayload`,
  cleared by anonymization. Any other new Candidate field needs both.

- Backup of :3010 before the wipe: `backups/aria-3010-before-wipe-20261204-1854.dump`
  (pg_dump -Fc as supabase_admin; gitignored, holds candidate PII and
  encrypted keys). Restore only on purpose.
- Workspace texts must stay well-formed UTF-16: a lone surrogate (half of a
  styled letter or emoji, from a .slice()) makes Postgres refuse the whole
  JSON save. Use `clip()` / `wellFormed()` (src/lib/utils.ts) for any text
  cut from a provider.
- Regexes over result text: no nested ambiguous quantifiers (a hyphen both
  in the word class and the separator backtracked exponentially and froze a
  run). tests/linkedin-search-plan.mts times hostile inputs.
- `authenticator` has statement_timeout 8 s on this stack: a heavy RPC can
  time out (finish of a run took 40 ms for 116 candidates, fine today).
- Extracting the vault Anthropic key outside the app is refused by the
  auto-mode classifier: probe search behaviour through ARIA runs only.

- Search area (shift 475): `src/lib/geo/gazetteer.ts` is offline and finite;
  a city it does not know makes the brief's area unknown (nothing filtered,
  the brief shows "ARIA does not recognise ..."). Common-word city names
  (Nice, Tours, Reading...) count only when capitalised. LinkedIn country
  subdomains are treated as the member's country (a hint, weaker than a
  stated place).
- `JobAnalysis` gained `searchRadiusKm` and `titleVariants`; any new field
  must also go into `sanitizeJobAnalysis` (store/campaign-actions.ts) and
  `JobAnalysisSchema` (sourcing-agent-contract.ts, strict).
- The brief extraction prompt's JSON shape must stay between line 2 and
  "TEXT:" (tests/ai-provider.mts parses it); guidance goes in line 1.
- The campaign page Validation list is now computed live
  (`deriveValidationWarnings` + stored notes with field "Brief").
- Stack Overflow source: 300 requests/day per server address without
  `STACKEXCHANGE_KEY`; one run makes up to 7 calls.
- LinkedIn role check (`lead-relevance.ts`): a test or fixture that sources
  a role different from its campaign's `jobAnalysis.title` now gets zero
  LinkedIn candidates; give the fixture a matching headline. The seed
  campaign objects are shared: `structuredClone(buildSeedState())` before
  mutating a brief.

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
