<p align="center">
  <img src="docs/readme/banner.png" alt="ARIA, Agentic Sourcing Platform: from a job brief to a shortlist you can contact" width="100%">
</p>

<p align="center">
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-1A0033?style=for-the-badge&logo=nextdotjs&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-6600AE?style=for-the-badge&logo=react&logoColor=white">
  <img alt="Claude Sonnet 5.5" src="https://img.shields.io/badge/Claude-Sonnet_5.5-7F00DA?style=for-the-badge&logo=anthropic&logoColor=white">
  <img alt="Self-hosted Supabase" src="https://img.shields.io/badge/Supabase-self--hosted-6600AE?style=for-the-badge&logo=supabase&logoColor=white">
  <img alt="POC: 8 recruiters" src="https://img.shields.io/badge/POC-8_recruiters-F8F060?style=for-the-badge&labelColor=1A0033">
</p>

<p align="center">
  <b>ARIA</b> is Mantu Group's recruiting console. Paste a hiring brief. ARIA finds matching people
  on LinkedIn, GitHub and Stack Overflow, scores each one out of 100 with the reasons, and drafts
  a first message. A recruiter approves every message before it is sent.
</p>

<p align="center">
  <a href="#see-it">See it</a> ·
  <a href="#run-it">Run it</a> ·
  <a href="#run-a-team-poc">Team POC</a> ·
  <a href="#ground-rules">Ground rules</a> ·
  <a href="#for-developers">Developers</a>
</p>

---

<img src="docs/readme/flow.png" alt="How a campaign runs: 1 Brief, 2 Source, 3 Score, 4 Reach out, 5 Autopilot" width="100%">

## See it

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/home.jpg" alt="Home: the day's next moves"></td>
    <td width="50%"><img src="docs/screenshots/campaigns.jpg" alt="Campaigns with their funnels"></td>
  </tr>
  <tr>
    <td><b>Home.</b> What needs you today: drafts to approve, new candidates, replies.</td>
    <td><b>Campaigns.</b> One per open role, each with its funnel and its next step.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/candidate.jpg" alt="A candidate with an explained score"></td>
    <td><img src="docs/screenshots/outreach.jpg" alt="Outreach awaiting approval"></td>
  </tr>
  <tr>
    <td><b>One score, explained.</b> Role, skills, experience, place: each criterion with its weight and its evidence.</td>
    <td><b>Approval before any send.</b> Drafts wait in Outreach. Approving the exact text sends it.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/candidates.jpg" alt="All candidates ranked"></td>
    <td><img src="docs/screenshots/pipeline.jpg" alt="Pipeline by stage"></td>
  </tr>
  <tr>
    <td><b>Candidates.</b> Everyone sourced, ranked by fit across campaigns.</td>
    <td><b>Pipeline.</b> Where each campaign stands, stage by stage.</td>
  </tr>
</table>

<sub>Screenshots from the synthetic demo: invented people, nothing sent.</sub>

## What it does

| | |
|---|---|
| **Brief** | Paste a job description on **New campaign** (one role or several). ARIA extracts the role, skills, seniority, place and search radius, and flags what is missing. |
| **Source** | Claude's web search finds public LinkedIn profiles, and GitHub and Stack Overflow find engineers. With the Chrome extension paired, ARIA reads each LinkedIn profile in full from the recruiter's own session. |
| **Score** | One score out of 100 with its reasons. People looking for a job come first. Profiles outside the search area are left out, and the run shows why. |
| **Reach out** | A personal draft per candidate. Approving it sends it, on LinkedIn from the recruiter's own account or by email. |
| **Autopilot** | Optional, and turned on by an admin. On a schedule, it finds new people and prepares their messages, and the drafts wait for approval. Sending without approval is off unless an admin allows it. |
| **Team** | Admins add users and set each person's monthly AI quota. The **AI costs** page shows what Claude costs, by activity. |

## Run it

### Synthetic demo (no Docker, no keys)

```bash
npm install
npm run dev
```

Open <http://localhost:3000>. Without Supabase settings, ARIA runs on invented data in the
browser. Nothing is stored and nothing is sent.

### Full local stack (Docker)

You need Docker with about 4 GB of memory, and Node 22 for the tooling.

```bash
# Needed to store API keys from Settings (encrypted at rest):
echo "DATA_ENCRYPTION_KEY=$(openssl rand -base64 32)" >> .env.local

docker compose up --build
```

Open <http://localhost:3000> and sign in as `admin@aria.local` / `admindemo123`. See
[`DOCKER.md`](DOCKER.md) for ports, resets and troubleshooting.

| Capability | How to turn it on |
|---|---|
| AI (briefs, LinkedIn search, drafts, chat) | Anthropic key in **Settings → AI & Models**. Without it, ARIA uses its rule-based fallbacks. |
| GitHub sourcing | Works without a key at 60 requests an hour. `GITHUB_TOKEN` raises the limit to 5,000. |
| Stack Overflow sourcing | Works without a key at 300 requests a day. `STACKEXCHANGE_KEY` raises it. |
| LinkedIn reads and sends | `LINKEDIN_BRIDGE_ENABLED=true`, then each person installs the extension from the app ([guide](docs/linkedin-bridge.md)). |
| Autopilot | `AGENTS_ENABLED=true` and the `agents` service. Then an admin turns it on ([guide](docs/autopilot.md)). |
| Odoo Recruitment | `ODOO_ENABLED=true` ([guide](docs/odoo.md)). |

[`.env.local.example`](.env.local.example) lists every variable. [`DEPLOYMENT.md`](DEPLOYMENT.md)
covers a server deployment (`docker-compose.prod.yml`, TLS, backups, upgrades).

## Run a team POC

A team in one workspace edits shared data at the same time, starts AI searches in the same
minute, and usually reaches ARIA from one office address. ARIA handles all three:

- **Simultaneous edits merge.** When two people save at the same moment, the second browser
  merges both changes and saves again. Before, it dropped its own edit.
- **The selected campaign is your own.** A teammate switching campaign no longer switches yours.
- **Saves are compressed.** Each save is gzipped, and a workspace can hold about 9,000 candidates.
- **AI searches retry.** When Anthropic refuses a request for load (429 or 529, nothing billed),
  ARIA waits and tries again.
- **Rate limits are per person.** People behind one office IP no longer share one limit.
- **Hourly snapshots.** The workspace is snapshotted every hour and kept 14 days, so a bad bulk
  delete can be undone.

Before day one, run the preflight and follow the runbook:

```bash
node scripts/poc-preflight.mjs --users 8 --env-file .env --env-file .env.app
```

[`docs/runbooks/poc-8-users.md`](docs/runbooks/poc-8-users.md) covers the AI budget, keys,
accounts, monitoring, troubleshooting and restoring a workspace. The default AI caps ($6 a day,
$30 a month) cover about 15 searches a day for the whole server. Raise them before a team starts.

## Ground rules

- **A person approves what is sent.** Drafts wait for approval, and approving the exact text
  sends it. An Autopilot sends without approval only when an admin allows it for the workspace
  and the campaign owner signs a standing approval.
- **LinkedIn runs in the recruiter's own Chrome.** It uses their own session, with no headless
  browser, no proxy, no fingerprint changes and no copied cookies. Fixed daily caps apply per
  person (80 profile views, 40 messages, 15 invitations). LinkedIn's terms forbid automated
  access, and the account owner carries that risk.
- **Keys stay on the server**, encrypted at rest. Every AI call is priced and capped per day,
  per month and per person.
- **Personal data can be erased.** An erased candidate becomes a tombstone that blocks
  re-import, and is removed from the workspace snapshots.

## For developers

| Area | Technology |
|---|---|
| App | Next.js 16 (App Router), React 19, TypeScript, Tailwind |
| Data and auth | Self-hosted Supabase: Postgres with row-level security, GoTrue, PostgREST, behind a Caddy gateway |
| AI | Anthropic Claude, called from the server only: Sonnet 5.5 for sourcing, drafts and chat, Haiku 5.5 for classify and extract |
| Runtime | Docker Compose: `docker-compose.yml` for local use, `docker-compose.prod.yml` for servers |

Every change keeps this gate green:

```bash
npm run typecheck && npm run typecheck:tests && npm test
```

Further reading:

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): code layout, data model, agents
- [`docs/SOURCING.md`](docs/SOURCING.md): sourcing, scoring and compliance
- [`docs/TESTING.md`](docs/TESTING.md): the test suites
- [`SECURITY.md`](SECURITY.md) and [`CONTRIBUTING.md`](CONTRIBUTING.md)
- [`AGENTS.md`](AGENTS.md): how Claude Code and Codex share this repository

### Brand

The app's tokens live in `src/styles/globals.css` (Mantu Brand DNA), and the font is Carlito
(self-hosted, metric-compatible with Calibri).

| Token | Hex | Used for |
|---|---|---|
| <img src="docs/readme/swatch-6600AE.svg" width="28" height="16" alt=""> Primary purple | `#6600AE` | Links, focus |
| <img src="docs/readme/swatch-7F00DA.svg" width="28" height="16" alt=""> Bright purple | `#7F00DA` | Primary actions |
| <img src="docs/readme/swatch-F8F060.svg" width="28" height="16" alt=""> Accent yellow | `#F8F060` | Highlights, key numbers |
| <img src="docs/readme/swatch-1A0033.svg" width="28" height="16" alt=""> Navy ink | `#1A0033` | Text, dark surfaces |

<sub>The product is ARIA, a Mantu Group product. The repository is MSourcing.</sub>
