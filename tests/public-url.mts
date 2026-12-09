import { test } from "node:test";
import assert from "node:assert/strict";
import { oauthRedirectUri, publicAppUrl, redirectOrigin } from "../src/lib/server/public-url";

test("OAuth callbacks follow the public app address, never a hard-coded localhost", () => {
  assert.equal(oauthRedirectUri("google", { NEXT_PUBLIC_APP_URL: "https://aria.example.com/" }), "https://aria.example.com/auth/google/callback");
  assert.equal(oauthRedirectUri("microsoft", { NEXT_PUBLIC_APP_URL: "https://aria.example.com" }), "https://aria.example.com/auth/microsoft/callback");
  assert.equal(oauthRedirectUri("google", { NEXT_PUBLIC_APP_URL: "https://aria.example.com", GOOGLE_REDIRECT_URI: "https://x.example/cb" }), "https://x.example/cb");
  assert.equal(oauthRedirectUri("google", {}), "http://localhost:3000/auth/google/callback");
  assert.equal(publicAppUrl({ NEXT_PUBLIC_APP_URL: "javascript:alert(1)" }), "http://localhost:3000");
  assert.equal(publicAppUrl({ NEXT_PUBLIC_APP_URL: "https://aria.example.com/path?q" }), "https://aria.example.com");
});

test("route-handler redirects use the public address, not the container's listen address", () => {
  // Behind the standalone server req.url is http://0.0.0.0:3000/... (seen on the deployment stack).
  assert.equal(redirectOrigin("http://0.0.0.0:3000/auth/signout", { NEXT_PUBLIC_APP_URL: "https://aria.example.com" }), "https://aria.example.com");
  assert.equal(redirectOrigin("http://0.0.0.0:3000/auth/signout", { NEXT_PUBLIC_APP_URL: "http://localhost:3200/" }), "http://localhost:3200");
  // Nothing configured (next dev): the request's own origin.
  assert.equal(redirectOrigin("https://aria.example.test/auth/callback?code=x", {}), "https://aria.example.test");
  assert.equal(redirectOrigin("https://aria.example.test/x", { NEXT_PUBLIC_APP_URL: "javascript:alert(1)" }), "https://aria.example.test");
});
