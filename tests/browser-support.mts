/* Which browser gets the "not Chrome" warning (src/lib/browser-support.ts). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { browserWarning, detectBrowser } from "../src/lib/browser-support";

const UA = {
  chromeMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
  chromeWin: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
  edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0",
  opera: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 OPR/118.0.0.0",
  firefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.7; rv:146.0) Gecko/20100101 Firefox/146.0",
  safari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15",
  chromeAndroid: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36",
  chromeIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/142.0.0.0 Mobile/15E148 Safari/604.1",
};
const brands = (...names: string[]) => names.map((brand) => ({ brand }));

test("desktop Chrome gets no warning", () => {
  for (const ua of [UA.chromeMac, UA.chromeWin]) {
    const info = detectBrowser({ userAgent: ua, brands: brands("Chromium", "Google Chrome", "Not_A Brand"), mobile: false });
    assert.deepEqual(info, { kind: "chrome", name: "Google Chrome" });
    assert.equal(browserWarning(info), null);
  }
  // No userAgentData (older Chrome): the user agent alone.
  assert.equal(detectBrowser({ userAgent: UA.chromeMac }).kind, "chrome");
});

test("other Chromium browsers are told only Chrome is supported", () => {
  assert.deepEqual(detectBrowser({ userAgent: UA.edge, brands: brands("Chromium", "Microsoft Edge") }), { kind: "chromium", name: "Microsoft Edge" });
  assert.deepEqual(detectBrowser({ userAgent: UA.edge }), { kind: "chromium", name: "Microsoft Edge" });
  assert.deepEqual(detectBrowser({ userAgent: UA.opera, brands: brands("Chromium", "Opera") }), { kind: "chromium", name: "Opera" });
  // Brave shows Chrome's user agent and brands, but exposes navigator.brave.
  assert.deepEqual(detectBrowser({ userAgent: UA.chromeMac, brands: brands("Chromium", "Google Chrome"), isBrave: true }), { kind: "chromium", name: "Brave" });
  assert.deepEqual(detectBrowser({ userAgent: UA.chromeMac, brands: brands("Chromium", "Not_A Brand") }), { kind: "chromium", name: "this Chromium browser" });
  // Headless Chromium (Playwright) was once named "Safari": "HeadlessChrome/" has no word boundary before "Chrome".
  const headless = UA.chromeMac.replace("Chrome/", "HeadlessChrome/");
  assert.deepEqual(detectBrowser({ userAgent: headless, brands: brands("Chromium", "HeadlessChrome") }), { kind: "chromium", name: "this Chromium browser" });
  assert.deepEqual(detectBrowser({ userAgent: headless }), { kind: "chromium", name: "this Chromium browser" });
  assert.match(browserWarning({ kind: "chromium", name: "Microsoft Edge" })?.body ?? "", /only supported in Chrome/);
  assert.match(browserWarning({ kind: "chromium", name: "this Chromium browser" })?.body ?? "", /^This Chromium browser can load/);
});

test("Firefox, Safari and phones are told what will not work", () => {
  assert.deepEqual(detectBrowser({ userAgent: UA.firefox }), { kind: "other", name: "Firefox" });
  assert.deepEqual(detectBrowser({ userAgent: UA.safari }), { kind: "other", name: "Safari" });
  assert.equal(detectBrowser({ userAgent: UA.chromeAndroid, brands: brands("Google Chrome"), mobile: true }).kind, "mobile");
  assert.equal(detectBrowser({ userAgent: UA.chromeIos }).kind, "mobile");
  const warning = browserWarning(detectBrowser({ userAgent: UA.firefox }));
  assert.match(warning?.title ?? "", /Firefox/);
  assert.match(warning?.body ?? "", /LinkedIn/);
  assert.equal(detectBrowser({ userAgent: "" }).kind, "other");
});
