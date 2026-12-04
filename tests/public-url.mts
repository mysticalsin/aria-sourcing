import { test } from "node:test";
import assert from "node:assert/strict";
import { oauthRedirectUri, publicAppUrl } from "../src/lib/server/public-url";

test("OAuth callbacks follow the public app address, never a hard-coded localhost", () => {
  assert.equal(oauthRedirectUri("google", { NEXT_PUBLIC_APP_URL: "https://aria.example.com/" }), "https://aria.example.com/auth/google/callback");
  assert.equal(oauthRedirectUri("microsoft", { NEXT_PUBLIC_APP_URL: "https://aria.example.com" }), "https://aria.example.com/auth/microsoft/callback");
  assert.equal(oauthRedirectUri("google", { NEXT_PUBLIC_APP_URL: "https://aria.example.com", GOOGLE_REDIRECT_URI: "https://x.example/cb" }), "https://x.example/cb");
  assert.equal(oauthRedirectUri("google", {}), "http://localhost:3000/auth/google/callback");
  assert.equal(publicAppUrl({ NEXT_PUBLIC_APP_URL: "javascript:alert(1)" }), "http://localhost:3000");
  assert.equal(publicAppUrl({ NEXT_PUBLIC_APP_URL: "https://aria.example.com/path?q" }), "https://aria.example.com");
});
