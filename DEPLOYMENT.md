# Deploying ARIA

This is the handoff for the team that runs ARIA outside a developer machine.
The local demo (`docker-compose.yml`, [DOCKER.md](DOCKER.md)) is not a
deployment: it uses public sample keys and a seeded demo account. Deployments
use **`docker-compose.prod.yml`** and a generated **`.env`**.

## What ships

Three first-party images, built from this repository. The local stack builds
the same three images.

| Image | Built from | Role |
|---|---|---|
| `<repo>/app` | `Dockerfile` (target `runtime`) | Next.js standalone server (`app`) and the autopilot clock (`agents`, same image) |
| `<repo>/bootstrap` | `docker/bootstrap/Dockerfile` (context: repo root) | One-shot jobs: database role passwords (`db-init`), migrations and first admin (`supabase-bootstrap`). Carries the SQL. |
| `<repo>/gateway` | `docker/gateway/Dockerfile` (context: `docker/`) | Caddy: the Supabase API gateway, and the optional TLS edge |

Three upstream images are pinned by version: `supabase/postgres:17.6.1.136`,
`supabase/gotrue:v2.189.0` and `postgrest/postgrest:v14.12`.

`<repo>` is `ARIA_IMAGE_REPOSITORY` (default `aria-sourcing`, for example
`myregistry.azurecr.io/aria`). The tag is `ARIA_IMAGE_TAG`.

| Service | Kind | Network | Published |
|---|---|---|---|
| db | permanent | `data` (internal, no route out) | nothing |
| db-init | job, runs on every `up` | data | nothing |
| auth (GoTrue) | permanent | data and default | nothing |
| rest (PostgREST) | permanent | data and default | nothing |
| gateway | permanent | default | `API_BIND:API_PORT` (default `127.0.0.1:54321`) |
| supabase-bootstrap | job, runs on every `up` | data and default | nothing |
| app | permanent | default | `APP_BIND:APP_PORT` (default `127.0.0.1:3000`) |
| agents | permanent | default | nothing |
| edge (profile `tls`) | optional | default | 80, 443 |

Volumes:

- `db_data`: the database. Back it up.
- `app_config`: AI spend totals.
- `edge_data` and `edge_config`: TLS certificates (tls profile only).

Nothing is mounted from the repository. A deployment host needs only
`docker-compose.prod.yml`, `.env`, the optional `.env.app`, and access to the
images.

## Requirements

- Docker Engine 25+ and Compose 2.24+.
- Two HTTPS origins: one for the app (`ARIA_APP_URL`, for example
  `https://aria.example.com`) and one for the API gateway (`ARIA_API_URL`, for
  example `https://api.aria.example.com`). Page scripts only call the app
  origin. Browsers navigate to the API origin for Microsoft sign-in only. The
  app reaches the API inside the network.
- Outbound HTTPS from the app container to the providers it uses (Anthropic,
  GitHub, the OAuth mail providers).

## First deployment on one host

```bash
# 1. Secrets: writes .env (mode 0600). Refuses to overwrite an existing one.
node scripts/generate-prod-env.mjs \
  --app-url https://aria.example.com \
  --api-url https://api.aria.example.com \
  --admin-email it-admin@example.com
#    Without Node: docker run --rm -u "$(id -u):$(id -g)" -v "$PWD:/w" -w /w \
#      node:22-bookworm-slim node scripts/generate-prod-env.mjs ...

# 2. Optional application settings (provider keys, OAuth clients, features)
cp .env.app.example .env.app && chmod 600 .env.app

# 3. Build (or pull, see the pipeline section), then start
docker compose -f docker-compose.prod.yml build
docker compose -f docker-compose.prod.yml up -d --wait --wait-timeout 600
#    With the bundled HTTPS edge (ports 80/443 open, DNS pointing at the host):
docker compose -f docker-compose.prod.yml --profile tls up -d --wait --wait-timeout 600
```

The order on every `up`:

1. db becomes healthy.
2. db-init sets each role's password.
3. auth and rest start.
4. The gateway starts.
5. supabase-bootstrap applies the migrations, creates the first admin (first
   start only) and proves the gateway contract.
6. app becomes ready (`/api/ready` checks the database, Auth and the exact
   migration ledger).
7. agents starts.

If a step fails, nothing after it starts. `docker compose -f
docker-compose.prod.yml logs <service>` names the cause.

Sign in at `ARIA_APP_URL` as `ARIA_ADMIN_EMAIL`, with the `ARIA_ADMIN_PASSWORD`
written in `.env`. Change that password under **My account**. Self sign-up is
off: admins add every user on the **Users** page.

## Build and release pipeline

The app image compiles its public configuration (`ARIA_APP_URL`,
`ARIA_API_URL`, `ANON_KEY`, `ALLOWED_EMAIL_DOMAIN`, `AZURE_LOGIN_ENABLED`) into
the JavaScript bundle. **Build one app image per environment** from that
environment's `.env`. At startup the image checks those values against its
runtime environment and refuses to start on a mismatch. The bootstrap and
gateway images hold no environment-specific values.

A pipeline step that builds and pushes all three images, given the
environment's `.env` from the secret store:

```bash
export ARIA_IMAGE_REPOSITORY=myregistry.azurecr.io/aria
export ARIA_IMAGE_TAG="$GIT_COMMIT_SHA"      # immutable tag per release
export ARIA_RELEASE_SHA="$GIT_COMMIT_SHA"    # full 40-character SHA
docker compose -f docker-compose.prod.yml --env-file "$ENV_FILE" build
docker compose -f docker-compose.prod.yml --env-file "$ENV_FILE" push app supabase-bootstrap gateway
```

The deploy step runs on the host, with the same `.env` and tag:

```bash
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d --wait --wait-timeout 600
```

`docker compose -f docker-compose.prod.yml config -q` validates a `.env`
without starting anything. It names every missing variable. The repository CI
runs it on every push (job **Deployment stack**).

## Configuration

- **`.env`**: infrastructure and secrets. Every variable is documented in
  `.env.production.example`. Secrets have no default: a missing one stops
  compose with `required variable X is missing a value`. The app also refuses to
  start outside localhost with the local demo's public sample keys.
- **`.env.app`** (optional): application settings, documented in
  `.env.app.example`. Values from `.env` take precedence.
  `NEXT_PUBLIC_*` values have no effect there (they are build-time).
- AI keys are best saved in the app (**Settings -> AI & Models**). They are
  stored encrypted with `DATA_ENCRYPTION_KEY`.

## TLS and reverse proxy

You have two options:

- **Bundled edge**: `--profile tls`. Caddy obtains and renews Let's Encrypt
  certificates for the two origins. Keep the `edge_data` volume.
- **Your own proxy or ingress** (Azure Front Door, Application Gateway,
  Traefik, nginx): route `ARIA_APP_URL` to `app:3000` and `ARIA_API_URL` to
  `gateway:8000` (or the published host ports). Set `APP_BIND` and `API_BIND`
  if the proxy runs on another machine. It must:
  - append the client address to `X-Forwarded-For`. Set `TRUSTED_PROXY_HOPS`
    to the number of proxies that append, so rate limits key on the real
    client;
  - either overwrite `X-Real-IP` with the client address and set
    `TRUST_X_REAL_IP=true`, or leave `TRUST_X_REAL_IP=false` (the default).
    The app then ignores that header, which a client can set itself;
  - not buffer responses: `/api/linkedin/stream` is a server-sent-events
    stream (Caddy flushes it on its own).

The app sends HSTS on non-loopback origins. Session cookies are `Secure`, so
plain HTTP works only on `localhost`.

Microsoft Entra ID sign-in (optional):

1. Set `AZURE_LOGIN_ENABLED=true`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`
   and `AZURE_TENANT_URL`.
2. Register `<ARIA_API_URL>/auth/v1/callback` as the redirect URI.
3. Rebuild the app image (the flag is build-time).

Only users an admin has added can sign in.

## Upgrades

1. Back up first (next section).
2. Build or pull the new tag, then run `up -d --wait`. supabase-bootstrap
   applies the new migrations in one transaction and records each file's
   SHA-256. A migration that was edited after it was applied fails the job
   instead of being re-applied. The app does not start on a database that does
   not match its migration ledger.
3. Roll back by restoring the backup and starting the previous tag. Migrations
   are forward-only.

## Backup and restore

Two things must be backed up together: the database, and the `.env` file. The
`.env` holds `DATA_ENCRYPTION_KEY`, without which stored provider keys and
mailbox tokens are unreadable, and the role passwords.

```bash
# Backup (consistent, online)
docker compose -f docker-compose.prod.yml exec -T db \
  pg_dump -U supabase_admin -d postgres -Fc > aria-$(date +%F).dump

# Restore into a fresh stack: start db only, restore, then start the rest
docker compose -f docker-compose.prod.yml up -d --wait db
docker compose -f docker-compose.prod.yml exec -T db \
  pg_restore -U supabase_admin -d postgres --clean --if-exists < aria-YYYY-MM-DD.dump
docker compose -f docker-compose.prod.yml up -d --wait
```

Test a restore on a separate host before you rely on it.

## Health and logs

- `GET /api/health`: process liveness.
- `GET /api/ready`: readiness (database, Auth, outbox, migration ledger).
  The container health check uses it.
- Logs go to Docker's json-file driver, capped at 50 MB per service
  (5 x 10 MB). Ship them with the host's collector.

## Secret rotation

| Secret | Procedure |
|---|---|
| `ARIA_ADMIN_PASSWORD` | Used once, at the first start. Change the password in the app; the variable is then ignored. |
| `JWT_SECRET`, `ANON_KEY`, `SERVICE_ROLE_KEY` | Rotate together. Re-sign both keys with the new secret (`signRoleKey` in `scripts/generate-prod-env.mjs`), rebuild the app image (the anon key is compiled in), then `up -d`. Every user signs in again. |
| `DB_POSTGRES_PASSWORD`, `DB_AUTH_PASSWORD`, `DB_REST_PASSWORD` | Change the value in `.env`, then `up -d`: db-init sets the new role passwords before Auth and REST start. |
| `DB_OWNER_PASSWORD` | db-init signs in with `DB_BOOTSTRAP_PASSWORD` or `DB_OWNER_PASSWORD`. Put the current owner password in `DB_BOOTSTRAP_PASSWORD` and the new one in `DB_OWNER_PASSWORD`, then `up -d`. `DB_BOOTSTRAP_PASSWORD` has no other use after the first start. |
| `DATA_ENCRYPTION_KEY` | Put the old key in `DATA_ENCRYPTION_PREVIOUS_KEYS` (JSON array) and the new one in `DATA_ENCRYPTION_KEY`, then restart. Never drop the old key before the stored secrets are re-encrypted. |
| `AGENT_RUNNER_SECRET`, `CRON_SECRET` | Change the value, then `up -d`. app and agents read the same values. |

## Security posture

The stack enforces the following:

- **Containers.**
  - Every service runs with `no-new-privileges`.
  - Every service except db and edge also drops all Linux capabilities and
    runs on a read-only root filesystem (writable tmpfs and volumes only).
  - The app runs as `node`, and the bootstrap jobs as `postgres`.
  - The edge keeps only `NET_BIND_SERVICE`.
- **Network.** The database is on an internal network with no route out and
  publishes no port. App and API bind to loopback unless you set otherwise.
- **Gateway.** It accepts only the anon and service keys. It routes only
  `/auth/v1` and `/rest/v1`, and answers 404 to everything else. CORS allows
  only `ARIA_APP_URL`. The Caddy admin API is off.
- **Authentication and session.**
  - Self sign-up is off and the minimum password length is 12.
  - The server signs users in (`/api/auth/password`; `/auth/azure` for
    Microsoft). The session is kept in `httpOnly`, `SameSite=Lax` cookies,
    `Secure` on HTTPS, which page scripts cannot read.
  - The browser has no Supabase client and no token. It reads and saves
    through the app's routes (`/api/workspace`, `/api/auth/me`), which run with
    the caller's session under row-level security. Writes must be same-origin
    JSON.
  - The demo login, the open demo mode and the local demo switches are absent
    from this stack, and the app refuses them off localhost.
- **Content Security Policy.**
  - Each page gets a fresh nonce (`src/proxy.ts`, `src/lib/csp.ts`), and
    `script-src` allows only nonced scripts (`'strict-dynamic'`). There is no
    `'unsafe-inline'` or `'unsafe-eval'` for scripts.
  - `connect-src` is the app origin only.
  - Pages render per request, so Next.js can stamp its scripts with the nonce.
  - API answers carry `default-src 'none'`.
  - Styles keep `'unsafe-inline'`, because React style attributes cannot carry
    a nonce. CSS cannot run code.
- **Rate limits.** They are shared by every app instance and survive restarts.
  Each request is recorded in Postgres (`rate_limit_hit`, migration 0016)
  under a SHA-256 of the key, so no address or user id is stored in clear. Sign-in is limited
  per client address and per account. If the database does not answer within
  2 s, the limit falls back to the instance's memory. It is never open.
- **Signed webhooks.** `/api/webhooks/email-inbound` and `email-delivery`
  accept a request once:
  - `X-Aria-Timestamp` (unix seconds) and `X-Aria-Signature` =
    hex(HMAC-SHA256(secret, `<timestamp>.<raw body>`));
  - the timestamp must be within 5 minutes of the server clock;
  - the same signature is refused for 10 minutes (shared store);
  - a retry must be signed again with a new timestamp;
  - with no secret (`EMAIL_*_WEBHOOK_SECRET`), every request is refused.
- **Application.**
  - HSTS, `frame-ancestors 'none'`, `nosniff` and a strict referrer policy are
    set.
  - Production without Supabase configuration fails closed (503).
  - Row-level security scopes every table to its workspace.

Scaling out: the AI spend ledger (`app_config` volume) and the autopilot tick
lock are still per process. Run one `app` replica and one `agents` replica
until they move to Postgres.

See [SECURITY.md](SECURITY.md) for reporting and invariants.
