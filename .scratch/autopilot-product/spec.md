# Autopilot as a product

Date: 2026-12-08 · Branch: mbe-branch · Status: shipped in d70fc286, e2e on :3010 (shift 479)

Owner ask (2026-12-08, French): audit the campaign autopilot, fix what is
wrong, and rework it into an ARIA product that makes recruiters proactive and
saves them time. It must be reliable and well designed. Admins turn it on or
off for the whole workspace.

Starting point: ADR 0002 POC (`docs/adr/0002-agents-runner.md`,
`.scratch/autonomous-agents/`), commit 1e737e8c.

## 1. Audit (what was wrong)

| # | Problem | Where | Effect |
|---|---|---|---|
| A1 | One contact row that throws (workspace save refused, database error) fails the whole tick; the next tick takes the same row first | `tick.ts` runTick / contactOne | The runner loops on one error; no other campaign is sourced or contacted |
| A2 | A sourcing step that throws (authority changed, provider error) fails the tick before later campaigns | `tick.ts` sourcingStep | Campaigns after it in the order are starved |
| A3 | Conditions about the owner or the server (bridge off, no LinkedIn paired, authority read error, look-up not back in 6 h) mark the pick `failed` | `tick.ts` contactOne, followUp | The best candidates are burned for good (one pick per candidate and campaign) |
| A4 | Turning an autopilot off, or revoking the delegation, mid-run leaves its durable sourcing run `active` | tick only loads enabled pilots; `sourcingStep` returns before closing | The campaign's run stays active forever: nobody else can scan the campaign (one active run per campaign) |
| A5 | "Stop all agents acting for me" revokes the delegation but leaves the autopilots On | `/api/agent/autopilot` revoke | The card says On, nothing runs, nobody is told |
| A6 | Turning off does not stop writes already queued in the owner's outbox | route disable / revoke | Messages still leave after the kill switch |
| A7 | Enable accepted when it cannot work: brief not reviewed, campaign closed, auto contact without LinkedIn paired | route enable | Silent "skipped" missions, burned picks |
| A8 | No cap on automatic contacts across campaigns | tick | 5 campaigns x 5 contacts x hourly piles up in the outbox, sent days later |
| A9 | Picks are made the moment the search ends, before the owner's extension reads the profiles in full; the autopilot never queued those reads | tick / scan-reads | Contacts chosen on thinner scores than a manual scan (owner rule 2026-12-07) |
| A10 | An admin cannot turn off someone else's autopilot in the UI although the text says so | card | Dead end |
| A11 | Nothing tells that the agents service is not running (`AGENTS_ENABLED` set, container stopped) | - | On :3010 the runner never ran; the card cannot tell |
| A12 | Only two modes: source only, or send without a click. No "prepare for my approval" | - | The safe, useful middle (spec B1, "90 % of the value") was never built |
| A13 | Schedule = "every N hours from when you clicked" | - | Results land at random hours, not when the recruiter starts the day |
| A14 | POC UI: raw numbers, raw states ("source · completed"), no status, no global view | card | Not a product |

## 2. The product

**Autopilot keeps each campaign moving while the recruiter is away.** On a
schedule (e.g. weekdays at 08:00, their time zone) it searches for new
candidates, reads their LinkedIn profiles in full through the owner's
extension, picks the best and prepares the first message. The recruiter
starts the day with new candidates and messages ready to approve in one
click.

Three modes per campaign:

| Mode | What it does | Who sends |
|---|---|---|
| Find candidates | Scheduled searches only | nobody |
| Find and prepare messages (default) | + the best N get a personalised LinkedIn draft in the approval queue (Outreach, Home's queue, the bell) | the recruiter, by approving (approval sends on LinkedIn, owner 2026-11-09) |
| Find and contact automatically | + the best N are invited/messaged from the owner's LinkedIn without a click (ADR 0002 standing approval) | the owner's extension |

Automatic mode degrades to "prepare" instead of failing: bridge off, LinkedIn
not paired, look-up not back in 3 days, or the admin disallowed automatic
sending: the draft goes to the approval queue with the reason.

### Admin controls (workspace-wide, Autopilot page)

- **Autopilot for the workspace**: on / off. Default OFF. Off pauses every
  autopilot (settings kept), stops running searches and cancels LinkedIn
  writes the agent queued that have not left yet.
- **Allow automatic sending**: off by default. Off, every autopilot prepares
  drafts instead; queued agent writes are cancelled.
- **Automatic contacts per person per day** (1-40, default 10).
- Server switches stay: `AGENTS_ENABLED` + `AGENT_RUNNER_SECRET`,
  `LINKEDIN_BRIDGE_ENABLED`, `AGENTS_LINKEDIN_ALLOWLIST`.

### Pages

- **/autopilot** (nav, Recruit): status of the workspace switch and the
  agents service, this week's numbers (new candidates, drafts waiting, sent),
  every campaign autopilot (mine first) with status, next run, last result,
  Run now / Turn off; recent activity. Admins get the workspace controls.
- **Campaign page card**: status pill (Off, Scheduled, Working, Needs
  attention), next run, last result, the agent's picks with their state; a
  setup panel (mode, schedule, depth, contacts per run, minimum score,
  consent for automatic mode only).

## 3. Reliability rules

- One failing row or campaign never blocks the others: errors are caught per
  row and per campaign, retried with backoff (contact: 3 tries; campaign:
  backoff 5 min doubling to 6 h, run closed after 5 errors in a row).
- Owner or server conditions never burn a pick: the row waits (`retry_at`)
  or falls back to a draft for approval.
- Turning off (owner, admin, revoke) stops the running search (run closed),
  releases picks not acted on yet, cancels the agent's queued LinkedIn writes
  that have not started sending.
- The runner records a heartbeat each tick; the UI says when it has not
  checked in for 5 minutes.
- "Prepare" mode stops picking while 2 x contacts-per-run drafts still wait
  for approval.
- Picks wait for the run's full profile reads (at most 2 h).

## 4. Decisions (agent, within the ask)

- Workspace switch default OFF; automatic sending default OFF. Admin opt-in.
- Default mode "prepare"; automatic needs the admin's permission, a paired
  LinkedIn and the owner's consent (sent to the server).
- Schedule presets: every day, weekdays, Monday and Thursday, every Monday;
  at an hour in the owner's time zone. Turning on runs once at once.
- First touch only; follow-ups and the manager email (issue 08) are out.
