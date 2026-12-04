# Deploying ARIA on Azure

For: the IT / DevOps team that will host ARIA. Status: prepared, not yet
deployed (no Azure access yet). Decision record: `docs/adr/0001-local-runtime-and-azure-target.md`.

## 1. What runs

| Service | Image | State | Notes |
|---|---|---|---|
| `app` | `aria-sourcing-app` (Next.js standalone, Node 22, user `node`, port 3000) | `/app/config` (encryption key in demo mode, AI spend ledger) | Liveness `GET /api/health`, readiness `GET /api/ready` |
| `agents` | same image, `node scripts/agents-runner.mjs` | none | Exactly one replica. Calls `/api/agent/tick` every minute and, with `CRON_SECRET`, `/api/cron/dispatch-outbound` every 5 min |
| `db` | `supabase/postgres:17.6.1.136` | all business data | Backups required |
| `auth` | `supabase/gotrue:v2.189.0` | none | Needs `API_EXTERNAL_URL`, `SITE_URL`, `URI_ALLOW_LIST` on the public URL |
| `rest` | `postgrest/postgrest:v14.12` | none | |
| `gateway` | `caddy:2.11.7-alpine` | none | Routes `/auth/v1` and `/rest/v1` |
| `db-init`, `supabase-bootstrap` | one-shot jobs | none | Role reconciliation, migrations, seed |

No Redis, no object storage, no Supabase Realtime or Storage.

## 2. Two hosting paths

**A. Azure VM + Docker Compose (recommended first, the ADR 0001 pilot).**
One Linux VM (4 vCPU / 16 GB is comfortable), Docker Engine and Compose,
the repository's `docker-compose.yml` plus an environment override, Postgres
data on a managed disk with snapshots. Same stack as on the developers'
Macs, so the fastest and least risky path for the presentation.

1. VM in a private subnet; HTTPS in front (Application Gateway, Front Door or
   Caddy on the VM with the public domain).
2. Build the images on the VM or in Azure Container Registry (section 3).
3. Put secrets in Key Vault; render the `.env` / `.env.local` files at deploy
   time from Key Vault (managed identity), never commit them.
4. `docker compose up -d`; check `GET https://<host>/api/ready` returns 200.

**B. Azure Container Apps + Azure Database for PostgreSQL Flexible Server (later).**
`app`, `auth`, `rest`, `gateway` as container apps, `agents` as a container
app with min = max = 1 replica, one-shot jobs as Container Apps jobs.
Blocker to solve first: the bootstrap requires `supabase_admin` to be a real
superuser, which Flexible Server does not give (open Codex finding
"Azure managed PostgreSQL is not a drop-in target"). Until that role contract
is proven, keep Postgres in a container on a VM or use path A.

## 3. Images: one build per environment

`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and
`NEXT_PUBLIC_APP_URL` are compiled into the browser bundle, and
`scripts/container-runtime.mjs` refuses to start when the runtime values
differ from the build (it also checks the migration ledger). So build the
image per environment (staging, production) with that environment's public
values:

```bash
az acr build -r <registry> -t aria-sourcing-app:<full-git-sha> \
  --build-arg NEXT_PUBLIC_APP_URL=https://aria.example.com \
  --build-arg NEXT_PUBLIC_SUPABASE_URL=https://aria.example.com \
  --build-arg NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key> .
```

Tag with the full commit SHA (the metadata script rejects a short one), or
leave `ARIA_RELEASE_SHA` unset.

## 4. Configuration

Required in every hosted environment (Key Vault references):

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_APP_URL` | Public HTTPS address. OAuth callbacks default to `<it>/auth/google/callback` and `<it>/auth/microsoft/callback` |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_URL` | Auth and database API (server uses `SUPABASE_URL`, e.g. `http://gateway:8000`) |
| `JWT_SECRET` and the Postgres role passwords | Stack secrets (generate new ones; the compose file holds public local samples) |
| `DATA_ENCRYPTION_KEY` | Encrypts saved provider keys (Anthropic, Odoo...). Back it up in Key Vault: losing it loses those keys. Rotation: `DATA_ENCRYPTION_PREVIOUS_KEYS` |
| `AGENT_RUNNER_SECRET` | Shared by `app` and `agents` (32+ characters) |
| `CRON_SECRET` | Same value for `app` and `agents`: enables the scheduled outbound dispatch |
| `ARIA_LOCAL_DEMO` | Must be unset in a hosted environment (it allows a generated key and the seeded demo login) |

Useful:

| Variable | Default | Purpose |
|---|---|---|
| `TRUSTED_PROXY_HOPS` | 1 | Proxies appending to `X-Forwarded-For`. Behind Front Door + Container Apps ingress use 2, so rate limits apply per client and not per proxy |
| `AI_MONTHLY_BUDGET_USD`, `AI_DAILY_BUDGET_USD` | 30, 6 | AI spend caps |
| `AI_USAGE_FILE` | `/app/config/ai-usage.json` | Put it on persistent storage (Azure Files) or the spend count resets at each restart |
| `ODOO_ENABLED` | off | Odoo integration switch, read at request time |
| `LINKEDIN_BRIDGE_ENABLED` and caps | off | LinkedIn bridge (owner decision 2026-11-06) |
| `AGENTS_ENABLED`, `AGENTS_LINKEDIN_ALLOWLIST` | off | Campaign autopilot (ADR 0002) |
| `GITHUB_TOKEN`, `STACKEXCHANGE_KEY` | none | Raise the free GitHub and Stack Exchange quotas |
| `NEXT_PUBLIC_ENABLE_AZURE_LOGIN` | off | Entra ID sign-in (see `SUPABASE_SETUP.md`) |

## 5. Probes, scaling, network

- Liveness: `GET /api/health` (no dependency). Readiness and startup:
  `GET /api/ready` (database, outbound queue, migration ledger, auth; 3 s per
  check; 503 until ready; rate-limited at 120 calls a minute per source).
- **Run the `app` at one replica for now.** Rate limits, the AI spend ledger
  and the agent tick lock are per process. Two replicas would double the
  caps and could run two autopilot ticks at once. Moving them to Postgres is
  the step before scaling out.
- `agents`: exactly one replica, no ingress.
- `/api/linkedin/stream` is a server-sent-events stream (closes after 5
  minutes, the browser reconnects). The ingress must not buffer responses;
  an idle timeout below 5 minutes only causes earlier reconnects.
- Outbound calls the app makes: `api.anthropic.com`, `api.github.com`,
  `api.stackexchange.com`, the Odoo URL if used, Gmail / Microsoft Graph if
  connected, Resend or SendGrid if used. Allow them on the egress firewall.

## 6. Logs, backups, operations

- Logs go to stdout/stderr (JSON lines from the agents runner, redacted
  `safeLog` lines from the app): Container Apps and the Azure Monitor agent
  collect them into Log Analytics with no code change.
- Back up Postgres daily (disk snapshot or `pg_dump`), keep the
  `DATA_ENCRYPTION_KEY` in Key Vault, test a restore before go-live.
- Register the OAuth redirect URIs (Google, Entra ID) on the public URL.
- Open items before production (see `_relay/codex-findings.md`): revoke the
  old exposed credentials, the managed-Postgres role contract, and a GDPR
  review of stored LinkedIn messages.
