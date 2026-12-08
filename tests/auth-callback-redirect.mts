import { mock } from "node:test";
import { NextRequest } from "next/server";

let pass = 0;
let fail = 0;
function ok(name: string, condition: boolean) {
  if (condition) pass += 1;
  else {
    fail += 1;
    console.log("FAIL:", name);
  }
}

const moduleUrl = (path: string) => new URL(`../${path}`, import.meta.url).href;
mock.module(moduleUrl("src/lib/supabase/server.ts"), {
  namedExports: {
    getServerSupabase: async () => ({
      auth: { exchangeCodeForSession: async () => ({ data: {}, error: null }) },
    }),
  },
});

const route = await import("../src/app/auth/callback/route");

const exploit = new URL("https://aria.example.test/auth/callback");
exploit.searchParams.set("code", "oauth-code");
exploit.searchParams.set("redirect", "/\\evil.example/phish");
const exploitResponse = await route.GET(new NextRequest(exploit));
const exploitLocation = exploitResponse.headers.get("location") ?? "";

ok("OAuth callback returns a redirect", exploitResponse.status >= 300 && exploitResponse.status < 400);
ok(
  "OAuth callback backslash payload stays on the application origin",
  new URL(exploitLocation).origin === exploit.origin,
);
ok("OAuth callback rejects the ambiguous redirect path", new URL(exploitLocation).pathname === "/");

const safe = new URL("https://aria.example.test/auth/callback");
safe.searchParams.set("code", "oauth-code");
safe.searchParams.set("redirect", "/campaigns?status=active#results");
const safeResponse = await route.GET(new NextRequest(safe));
ok(
  "OAuth callback preserves a valid same-origin relative target",
  safeResponse.headers.get("location") === "https://aria.example.test/campaigns?status=active#results",
);

// Sign-up is off (owner 2026-12-08): a Microsoft account no admin added is
// refused by GoTrue, and the sign-in page says what to do.
const refused = new URL("https://aria.example.test/auth/callback");
refused.searchParams.set("error", "access_denied");
refused.searchParams.set("error_code", "signup_disabled");
refused.searchParams.set("error_description", "Signups not allowed for this instance");
const refusedLocation = new URL((await route.GET(new NextRequest(refused))).headers.get("location") ?? "");
ok("a refused sign-up lands on the sign-in page", refusedLocation.origin === refused.origin && refusedLocation.pathname === "/login");
ok("the sign-in page explains that an admin adds accounts", /Ask an ARIA admin to add you/.test(refusedLocation.searchParams.get("error") ?? ""));
const other = new URL("https://aria.example.test/auth/callback?error=server_error&error_description=%3Cscript%3E");
const otherLocation = new URL((await route.GET(new NextRequest(other))).headers.get("location") ?? "");
ok("another provider error is not echoed", otherLocation.searchParams.get("error") === "Sign-in failed. Please try again.");

const { readFileSync } = await import("node:fs");
ok("self sign-up is off in the Docker stack", /GOTRUE_DISABLE_SIGNUP: "true"/.test(readFileSync("docker-compose.yml", "utf8")));
ok(
  "self sign-up is off for the Supabase CLI",
  !/^enable_signup = true$/m.test(readFileSync("supabase/config.toml", "utf8").split("[auth.sms]")[0]),
);

console.log(`RESULT auth-callback-redirect: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
