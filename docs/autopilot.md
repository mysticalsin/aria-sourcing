# Autopilot

Autopilot keeps a campaign moving while the recruiter works on something
else. On a schedule it searches for new candidates, has the owner's ARIA
extension read their LinkedIn profiles in full, picks the best and prepares
their first LinkedIn message. The recruiter starts the day with new
candidates and messages ready to approve in one click.

Decision record: ADR 0002 (`docs/adr/0002-agents-runner.md`). Product spec
and audit: `.scratch/autopilot-product/spec.md`.

## For recruiters

Each campaign has an **Autopilot** card (campaign page) and the
**Autopilot** page lists every campaign's autopilot.

| Mode | What it does | Who sends |
|---|---|---|
| Find candidates | Scheduled searches only | nobody |
| Find and prepare messages (default) | + the best N candidates get a personalised LinkedIn draft in the approval queue (Outreach, Home, the bell) | you, by approving: approval sends it from your LinkedIn |
| Find and contact automatically | + the best N are invited or messaged from your LinkedIn without a click | your ARIA extension, at the bridge's pace |

- **Schedule:** every day, weekdays, Monday and Thursday, or every Monday, at
  an hour of your time zone. Turning it on runs a first search at once.
  **Run now** queues a search for the next minute.
- **Search:** the campaign's reviewed brief and LinkedIn search (web search,
  with your AI quota) plus its GitHub query. Each run looks further than the
  previous one (`previousWebSearchRuns`), so it finds new people.
- **Picks:** people looking for a job first, then the best match scores, at
  or above the minimum score. Never someone already contacted, with a draft,
  marked do-not-contact, unsubscribed, suppressed or erased; never twice.
  Picks wait up to 2 h for the extension's full profile reads, so they use
  the better scores.
- **Prepare mode** stops picking while twice "contacts per run" drafts still
  wait for approval: the queue never piles up.
- **Automatic mode** needs the admins' permission, your paired LinkedIn and
  your consent (the standing approval). When it cannot send (automatic
  sending off, bridge off, LinkedIn not paired, outside the server allowlist,
  your browser did not look the profile up in 3 days), the message goes to
  the approval queue instead, with the reason. It never burns the pick.
- **Turn off:** the running search stops (its run is closed), picks not
  drafted yet are released, LinkedIn writes queued by the agent that have
  not started sending go back to the approval queue. Drafts stay.
- **Stop all agents acting for me** (Autopilot page): the same for every
  autopilot you own, and the delegation is revoked.

## For admins

On the Autopilot page, admins control the whole workspace
(`agent_workspace_policies`, default OFF):

- **Autopilot for the workspace:** off pauses every autopilot at once
  (settings kept, picks wait), stops running searches and sends unsent
  automatic LinkedIn writes back to approval. Recruiters cannot turn one on
  while it is off.
- **Allow automatic LinkedIn sending:** off by default. Off, automatic mode
  behaves like prepare mode and unsent automatic writes go back to approval.
- **Automatic contacts per person per day:** 1-40 (default 10), all
  campaigns together; the bridge's own caps (`LINKEDIN_BRIDGE_*`) still apply.

`src/lib/linkedin-bridge/agent.ts` (`agentMayQueue`) re-reads the policy,
the campaign's standing approval and the owner's delegation before every
outbox insert; `tests/linkedin-bridge.mts` checks it.

## Server

- The `agents` Compose service (`scripts/agents-runner.mjs`) calls
  `POST /api/agent/tick` every minute with `AGENT_RUNNER_SECRET`. Off unless
  the app has `AGENTS_ENABLED=true` and a 32+ character
  `AGENT_RUNNER_SECRET`, and the `agents` service runs.
- Each tick records a heartbeat (`agent_runner_status`). The pages say when
  the service has not checked in for 5 minutes.
- Contacts need `LINKEDIN_BRIDGE_ENABLED=true`.
- `AGENTS_LINKEDIN_ALLOWLIST` (demos and tests): when set, only those
  LinkedIn profiles can be contacted **automatically**; the others get a
  draft for approval. A value with no valid profile means nobody.

## Reliability

`src/lib/agents/tick.ts`, tested with fakes in `tests/agents-autopilot.mts`.

- One tick = follow-ups, then at most one contact, else one search step.
- An error stays with its row or campaign: a contact is retried 3 times
  (back-off 5 min, doubling), a campaign backs off (5 min to 6 h) while the
  others run, and its search is closed after 5 errors in a row.
- A turned-off, paused or unauthorised autopilot's search is closed by the
  next tick (and at once by the routes), so a campaign's run never stays
  active behind it (one active run per campaign).
- Drafts waiting for approval are followed every 2 minutes (approved, sent,
  rejected, deleted).

## Tables

Migrations `0009_agents_runner.sql` and `0014_autopilot_product.sql`, service
role only: `agent_workspace_policies`, `agent_runner_status`,
`agent_delegations`, `agent_campaign_autopilots` (one per campaign: mode,
schedule, run_hour, timezone, failures, last_error), `agent_missions`
(searches and picks, `added`, `reads_until`), `agent_outreach` (one per
candidate and campaign: state, mode, attempts, retry_at, queued_at).

Routes: `GET/POST /api/agent/autopilot` (one campaign), `GET/POST
/api/agent/overview` (Autopilot page; POST = admin policy),
`POST /api/agent/tick` (runner only).
