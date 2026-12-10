# Running ARIA for a team POC (8 recruiters)

This runbook is for the admin who runs the POC: what to set before day one,
what to watch during it, and how to recover when something goes wrong.

ARIA was built and tested mostly by one person at a time. A team in one
workspace adds three kinds of load: people editing the same data at the same
moment, several AI searches starting in the same minute, and everyone reaching
the app from the same office network. Each section below covers one of them.

## What changed for teams (shift 484)

| Risk with 8 people | What ARIA does now |
|---|---|
| Two people save at the same moment, and the second edit was dropped ("Reapply your last edit"). | The browser merges: your changes since the last sync are replayed on your teammate's version, item by item (candidate, campaign, message). If both of you change the same field, the last change wins. If a teammate deleted something you had just edited, the deletion is kept and an activity says so. |
| A teammate switching campaign switched yours too (the selection was shared). | The selected campaign is per browser. It is remembered there and is never saved for the team. |
| Every save sends the whole workspace (2.6 kB per candidate), and saves were refused above 8 MB (about 3,000 candidates). | Big saves are gzipped (about 8x smaller) and the ceiling is 24 MB (about 9,000 candidates). |
| Anthropic refuses requests when the team goes over its per-minute limit (429) or is overloaded (529). The search failed. | These refusals cost nothing, so ARIA waits and retries: up to 4 tries and 40 s for a search, 15 s for chat. |
| The whole office shares one IP address, so it shared one rate-limit bucket. Two people bulk-approving drafts blocked each other. | Signed-in routes give each person their own limit. The per-address limit is sized for a team. Sign-in allows 30 tries a minute per address and 10 per account every 15 minutes. |
| An admin on `localhost` handed out invitation links that only opened on their own computer. | The link uses the shared address (`NEXT_PUBLIC_APP_URL`) when the admin is on localhost, and the dialog warns when no shared address is known. |
| A bad bulk delete could not be undone. | Hourly snapshots of the workspace, kept 14 days (migration 0017). See [Restore a workspace](#restore-a-workspace). |

## Before day one

### 1. Run the preflight

```bash
node scripts/poc-preflight.mjs --users 8 --env-file .env --env-file .env.app
```

The script prints OK, WARN or FAIL for each setting. It never prints a
secret. Fix every FAIL line before day one.

### 2. Size the AI budget

One LinkedIn search costs about $0.40 (measured in shift 483, Sonnet 5.5). The
defaults allow $6 a day and $30 a month for the whole server, which is about 15
searches a day and 75 a month. Eight recruiters use that up on the first
morning.

| Setting | Default | For 8 recruiters |
|---|---|---|
| `AI_DAILY_BUDGET_USD` | 6 | 20 (about 50 searches a day) |
| `AI_MONTHLY_BUDGET_USD` | 30 | 300 |
| Anthropic workspace spend limit (console) | none | the same monthly figure: the real ceiling |
| Per-person quota (**Users** page) | none | about $40 a month, so one person cannot use the whole team's budget |

Set the caps in `.env.app` (production compose) or in the stack's override
file (`docker-compose.3010.local.yml` on the owner's Mac), then restart the app.

Check the Anthropic workspace's **rate limits** too. A search reads about 100k
input tokens over a few minutes. If the organisation's input tokens per minute
is low (lower usage tiers), several searches at once get 429 answers. ARIA now
waits and retries them, so they go through, only slower.

### 3. Sourcing keys

- `GITHUB_TOKEN`: without it, GitHub allows 60 requests an hour for the whole
  server, and a team runs out in minutes.
- `STACKEXCHANGE_KEY`: without it, Stack Overflow allows 300 requests a day per
  server address. A run makes up to 7, so the limit is about 40 runs a day.

### 4. Address and accounts

- Serve ARIA on one HTTPS address that everyone can reach (`ARIA_APP_URL`,
  built into the image as `NEXT_PUBLIC_APP_URL`). Behind a proxy, set
  `TRUSTED_PROXY_HOPS` to the number of proxies that append to
  `X-Forwarded-For`, so that rate limits see each person's address.
- Create the 7 accounts on the **Users** page (self sign-up is off). Everyone
  with the same email domain joins the same workspace. Send each person their
  link with **Copy message**.
- Each recruiter uses Google Chrome, installs the extension from the app, and
  pairs **their own** LinkedIn account. LinkedIn caps apply per person: 80
  profile views (reads and lookups), 40 messages and 15 invitations a day.
- Autopilot: if `AGENTS_LINKEDIN_ALLOWLIST` is set, automatic contacts go only
  to those profiles. Drafts that wait for approval are not limited by it.

### 5. Backups

The hourly snapshots cover the workspace document only. Also take a nightly
`pg_dump` (see `DEPLOYMENT.md`, "Backup and restore"), and keep `.env` with it.

## During the POC

### Watch the workspace size

The whole team shares one document. Saves are refused above 24 MB, which is
about 9,000 candidates.

```sql
-- as supabase_admin
select w.name,
       pg_size_pretty(octet_length(s.state::text)::bigint) as size,
       jsonb_array_length(s.state->'candidates') as candidates,
       s.updated_at
  from workspace_state s join workspaces w on w.id = s.workspace_id
 order by octet_length(s.state::text) desc;
```

Above 15 MB, plan a clean-up: archive or delete finished campaigns and their
candidates. Moving candidates out of the shared document is the long-term fix,
and it is not done yet.

### Health

- `GET /api/ready`: database, Auth, outbox and migration ledger. It reports
  not ready while the database misses migration 0017, so rerun the bootstrap
  (supabase-bootstrap) after the upgrade.
- **AI costs** page (admin): spend per day and per activity. The **Users** page
  shows each person's spend against their quota.
- App logs: `workspace save refused: too large` means the document reached
  24 MB. `Upstream error 429` or `529` that remain after the retries mean the
  Anthropic limits are too low for the team.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| "Daily AI budget reached." / "Monthly AI budget reached." | Server-wide caps | Raise `AI_DAILY_BUDGET_USD` / `AI_MONTHLY_BUDGET_USD`, restart the app. |
| "Your AI quota could not be checked" or a quota message for one person | Per-person quota on the Users page | Raise that person's quota. |
| A search fails with "unavailable" during busy minutes | Anthropic 429/529 that remained after 4 tries | Raise the Anthropic tier or rate limit, or spread the team's searches. |
| "Changes are not saved" banner | Network or database error (not a teammate's save: those are merged) | **Retry** in the banner. If it says the workspace is too large, see the size section above. |
| Activity "A teammate deleted what you were editing" | A teammate deleted an item you had just changed | Expected: the deletion wins. Restore from a snapshot if it was a mistake. |
| HTTP 429 on sign-in | 10 wrong passwords for one account in 15 minutes | Wait 15 minutes, or reset the password from the Users page. |
| An invitation link opens nothing | The link points to localhost | Open ARIA on the shared address, then use **New link** on the user's row. |
| GitHub source returns nothing after a few runs | 60 requests an hour without `GITHUB_TOKEN` | Set `GITHUB_TOKEN`. |

## Restore a workspace

Snapshots are taken on save, at most one an hour per workspace, and kept for
14 days. Each one holds the version from **before** that save. Only postgres or
supabase_admin can read them, because they hold candidate data. When a
candidate is erased, all of the workspace's snapshots are deleted, so an
erased person never survives in the history.

```sql
-- 1. Find the workspace and the snapshot to go back to
select id, captured_at, state_updated_at,
       jsonb_array_length(state->'campaigns')  as campaigns,
       jsonb_array_length(state->'candidates') as candidates
  from workspace_state_history
 where workspace_id = '<workspace id>'
 order by captured_at desc;

-- 2. Keep the current version, then restore
begin;
insert into workspace_state_history (workspace_id, state, state_updated_at)
  select workspace_id, state, updated_at from workspace_state where workspace_id = '<workspace id>';
update workspace_state
   set state = (select state from workspace_state_history where id = <snapshot id>)
 where workspace_id = '<workspace id>';
commit;
```

Open browsers pick up the restored version within 15 seconds. A browser that
still has unsaved edits merges them onto the restored version. Ask everyone to
reload after a restore.

## Known limits

- **One app instance.** The AI spend totals and the Autopilot clock lock live in
  the app process. Run one app replica. Rate limits are shared in Postgres in
  production.
- **Same field, same moment: the last save wins.** Merging works per field. If
  two people change the same candidate's stage within a second, the later save
  keeps its value.
- **The shared document grows.** Every candidate of every campaign is in one
  document, and each open browser downloads it again when a teammate saves.
  This is fine at POC scale (a few thousand candidates, compressed on the
  wire). Moving candidates into their own table is the next step after the POC.
