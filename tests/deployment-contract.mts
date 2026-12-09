import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { assertDeployableSecrets } from "../scripts/container-runtime.mjs";
import { buildProductionEnv, publicOrigin, signRoleKey } from "../scripts/generate-prod-env.mjs";

/* The deployment stack (docker-compose.prod.yml + .env from
 * scripts/generate-prod-env.mjs): no secret in the file, nothing of the local
 * demo, every variable documented, and hardened containers. */

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const prod = source("docker-compose.prod.yml");
const example = source(".env.production.example");
const runSh = source("docker/bootstrap/run.sh");
const edge = source("docker/edge/Caddyfile");

const serviceBlock = (name: string) => {
  const start = prod.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `service ${name} exists`);
  const next = prod.slice(start + 1).search(/\n  [a-z][a-z-]*:\n|\nnetworks:\n/);
  return prod.slice(start, next < 0 ? undefined : start + 1 + next);
};
const SERVICES = ["db", "db-init", "auth", "rest", "gateway", "supabase-bootstrap", "app", "agents", "edge"];
const parseEnv = (text: string) =>
  Object.fromEntries(text.split("\n").filter((line) => /^[A-Z_][A-Z0-9_]*=/.test(line)).map((line) => {
    const at = line.indexOf("=");
    return [line.slice(0, at), line.slice(at + 1).replace(/^"(.*)"$/, "$1")];
  }));

test("the deployment compose file holds no secret and nothing of the local demo", () => {
  for (const banned of ["eyJ", "local_", "admindemo123", "supabase-demo", "DEMO_ADMIN_PASSWORD", "ARIA_LOCAL_DEMO", "ENABLE_DEMO_LOGIN", "DEMO_SESSION_SECRET", "aria.local", "env_file:\n      - path: .env.local"]) {
    assert.ok(!prod.includes(banned), `docker-compose.prod.yml must not contain ${banned}`);
  }
  assert.match(serviceBlock("supabase-bootstrap"), /ARIA_BOOTSTRAP_PROFILE: production/);
});

test("every secret is required: a missing one stops compose instead of defaulting", () => {
  for (const name of ["JWT_SECRET", "ANON_KEY", "SERVICE_ROLE_KEY", "DB_BOOTSTRAP_PASSWORD", "DB_OWNER_PASSWORD", "DB_POSTGRES_PASSWORD", "DB_AUTH_PASSWORD", "DB_REST_PASSWORD", "AGENT_RUNNER_SECRET", "CRON_SECRET", "DATA_ENCRYPTION_KEY", "ARIA_ADMIN_EMAIL", "ARIA_ADMIN_PASSWORD", "ARIA_APP_URL", "ARIA_API_URL"]) {
    assert.match(prod, new RegExp(`\\$\\{${name}:\\?`), `${name} is required`);
    assert.ok(!new RegExp(`\\$\\{${name}:-`).test(prod), `${name} has no default`);
  }
});

test("every variable the stack reads is documented, and the generator writes every required one", () => {
  const used = new Set([...prod.matchAll(/\$\{([A-Z_][A-Z0-9_]*)/g)].map((match) => match[1]!));
  const documented = new Set(Object.keys(parseEnv(example)));
  for (const name of used) assert.ok(documented.has(name), `${name} is documented in .env.production.example`);
  const generated = parseEnv(buildProductionEnv({ appUrl: "https://aria.example.test", apiUrl: "https://api.aria.example.test", adminEmail: "ops@example.test" }));
  for (const name of [...prod.matchAll(/\$\{([A-Z_][A-Z0-9_]*):\?/g)].map((match) => match[1]!)) {
    assert.ok(generated[name], `the generator fills ${name}`);
  }
  for (const name of Object.keys(generated)) assert.ok(used.has(name), `${name} written by the generator is read by the stack`);
});

test("containers are hardened and the database is unreachable from outside", () => {
  for (const name of SERVICES) {
    assert.match(serviceBlock(name), /<<: \*(hardened|locked_down)/, `${name} runs with no-new-privileges`);
  }
  for (const name of ["db-init", "auth", "rest", "gateway", "supabase-bootstrap", "app", "agents"]) {
    assert.match(serviceBlock(name), /<<: \*locked_down/, `${name} drops every capability on a read-only filesystem`);
  }
  assert.match(prod, /x-locked-down: &locked_down\n  <<: \*hardened\n  cap_drop: \[ALL\]\n  read_only: true/);
  assert.match(prod, /x-hardened: &hardened\n  security_opt:\n    - no-new-privileges:true/);
  assert.ok(!serviceBlock("db").includes("ports:"), "the database publishes no port");
  assert.match(serviceBlock("db"), /networks: \[data\]/);
  assert.match(prod, /\n  data:\n    internal: true/);
  for (const name of ["gateway", "app"]) {
    assert.match(serviceBlock(name), /"\$\{(API|APP)_BIND:-127\.0\.0\.1\}:/, `${name} binds to loopback unless told otherwise`);
  }
  assert.match(serviceBlock("gateway"), /CORS_ALLOW_ORIGIN: \*app_url/);
  assert.match(serviceBlock("edge"), /profiles: \[tls\]/);
  assert.match(serviceBlock("edge"), /cap_add: \[NET_BIND_SERVICE\]/);
});

test("images are self-contained: nothing is mounted from the repository", () => {
  assert.ok(!/- \.\/(docker|supabase)\//.test(prod), "no bind mount of repository files");
  const bootstrap = source("docker/bootstrap/Dockerfile");
  assert.ok(bootstrap.includes("COPY supabase/migrations /migrations"));
  assert.ok(bootstrap.includes("COPY docker/bootstrap/supabase-admin-reconciliation.sql /opt/aria/supabase-admin-reconciliation.sql"));
  assert.ok(source("docker/gateway/Dockerfile").includes("COPY edge/Caddyfile /etc/caddy/Edge.Caddyfile"));
  assert.match(source("Dockerfile"), /^USER node$/m);
  assert.match(bootstrap, /^USER postgres$/m);
});

test("the bootstrap production profile has no default admin and never touches an existing one", () => {
  assert.match(runSh, /production\)\n    ADMIN_EMAIL="\$\{ARIA_ADMIN_EMAIL:\?/);
  assert.match(runSh, /ADMIN_PW="\$\{ARIA_ADMIN_PASSWORD:\?/);
  assert.match(runSh, /"\$\{#ADMIN_PW\}" -lt 12/);
  assert.match(runSh, /if \[ "\$PROFILE" = production \] && \[ -z "\$CREATED" \]; then/);
  assert.match(runSh, /if \[ "\$PROFILE" = local \]; then\necho "\[bootstrap\] renaming the pre-rename admin account/);
});

test("the TLS edge overwrites the client's X-Real-IP", () => {
  assert.match(edge, /header_up X-Real-IP \{remote_host\}/);
  assert.equal((edge.match(/import client_ip/g) ?? []).length, 2);
  assert.match(edge, /admin off/);
});

test("the generator signs role keys with the stack's JWT secret and validates its inputs", () => {
  const key = signRoleKey("service_role", "s".repeat(64), 1_700_000_000);
  const [header, payload, signature] = key.split(".");
  assert.equal(signature, createHmac("sha256", "s".repeat(64)).update(`${header}.${payload}`).digest("base64url"));
  const claims = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8"));
  assert.deepEqual(claims, { role: "service_role", iss: "supabase", iat: 1_700_000_000, exp: 1_700_000_000 + 315_360_000 });

  const env = parseEnv(buildProductionEnv({ appUrl: "https://aria.example.test", apiUrl: "https://api.aria.example.test", adminEmail: "ops@example.test" }));
  assert.equal(Buffer.from(env.DATA_ENCRYPTION_KEY!, "base64").length, 32);
  assert.ok(env.ARIA_ADMIN_PASSWORD!.length >= 12);
  for (const name of ["DB_BOOTSTRAP_PASSWORD", "DB_OWNER_PASSWORD", "DB_POSTGRES_PASSWORD", "DB_AUTH_PASSWORD", "DB_REST_PASSWORD"]) {
    assert.match(env[name]!, /^[0-9a-f]{48}$/, `${name} is URL-safe`);
  }
  assert.equal(new Set([env.DB_OWNER_PASSWORD, env.DB_POSTGRES_PASSWORD, env.DB_AUTH_PASSWORD, env.DB_REST_PASSWORD]).size, 4);
  // What the generator produces passes the app's own startup check.
  assert.doesNotThrow(() => assertDeployableSecrets({ NEXT_PUBLIC_APP_URL: env.ARIA_APP_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY: env.ANON_KEY, SUPABASE_SERVICE_ROLE_KEY: env.SERVICE_ROLE_KEY, AGENT_RUNNER_SECRET: env.AGENT_RUNNER_SECRET, CRON_SECRET: env.CRON_SECRET }));

  assert.throws(() => publicOrigin("--app-url", "http://aria.example.test"), /https/);
  assert.equal(publicOrigin("--app-url", "http://localhost:3200", { allowHttp: true }), "http://localhost:3200");
  for (const bad of ["https://aria.example.test/app", "https://user:pw@aria.example.test", "https://aria.example.test/?x=1", "not a url"]) {
    assert.throws(() => publicOrigin("--app-url", bad));
  }
  assert.throws(() => buildProductionEnv({ appUrl: "https://a.example.test", apiUrl: "https://a.example.test", adminEmail: "ops@example.test" }), /different origins/);
  assert.throws(() => buildProductionEnv({ appUrl: "https://a.example.test", apiUrl: "https://b.example.test", adminEmail: "not-an-email" }), /email/);
});
