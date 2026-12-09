/* The Chrome extension download (src/lib/extension): a valid zip of
 * extensions/linkedin-bridge, set to this ARIA's address; never to another
 * host; never over plain http except localhost. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { inflateRawSync } from "node:zlib";
import { NextRequest } from "next/server";

const url = (p: string) => new URL(`../${p}`, import.meta.url).href;
mock.module(url("src/lib/supabase/config.ts"), { namedExports: { supabaseEnabled: false, prodFailClosed: () => null } });
mock.module(url("src/lib/supabase/server.ts"), { namedExports: { getServerSupabase: async () => null } });

const { crc32, zip } = await import("../src/lib/extension/zip");
const { buildExtensionZip, extensionOrigin, extensionVersion, packagedConfig } = await import("../src/lib/extension/package");
const { compareVersions, extensionOutdated } = await import("../src/lib/extension/version");
const { GET } = await import("../src/app/api/extension/download/route");

/** Read every file of a zip back (local headers), checking sizes and CRCs. */
function unzip(buffer: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const crc = buffer.readUInt32LE(offset + 14);
    const size = buffer.readUInt32LE(offset + 18);
    const rawSize = buffer.readUInt32LE(offset + 22);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const name = buffer.subarray(offset + 30, offset + 30 + nameLength).toString("utf8");
    const body = buffer.subarray(offset + 30 + nameLength, offset + 30 + nameLength + size);
    const data = method === 8 ? inflateRawSync(body) : Buffer.from(body);
    assert.equal(data.length, rawSize, name);
    assert.equal(crc32(data), crc, name);
    files.set(name, data);
    offset += 30 + nameLength + size;
  }
  assert.equal(buffer.readUInt32LE(offset), 0x02014b50, "central directory follows the entries");
  const end = buffer.length - 22;
  assert.equal(buffer.readUInt32LE(end), 0x06054b50);
  assert.equal(buffer.readUInt16LE(end + 10), files.size);
  return files;
}

test("crc32 and the zip writer round-trip", () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
  const archive = zip([{ name: "a/" }, { name: "a/x.txt", data: Buffer.from("hello ".repeat(50)) }, { name: "a/y.bin", data: Buffer.from([1, 2, 3]) }]);
  const files = unzip(archive);
  assert.equal(files.get("a/x.txt")?.toString(), "hello ".repeat(50));
  assert.deepEqual([...(files.get("a/y.bin") ?? [])], [1, 2, 3]);
  assert.deepEqual(zip([{ name: "a.txt", data: Buffer.from("x") }]), zip([{ name: "a.txt", data: Buffer.from("x") }]), "same files, same bytes");
  assert.throws(() => zip([{ name: "../evil", data: Buffer.from("x") }]));
  assert.throws(() => zip([{ name: "/etc/passwd", data: Buffer.from("x") }]));
});

test("the download is the extension folder, set to this ARIA", () => {
  const { zip: archive, version } = buildExtensionZip("https://aria.corp.test", true);
  assert.equal(version, extensionVersion());
  const files = unzip(archive);
  const names = [...files.keys()];
  assert.ok(names.every((n) => n.startsWith("aria-linkedin-extension/")));
  assert.ok(names.includes("aria-linkedin-extension/manifest.json"));
  assert.ok(names.includes("aria-linkedin-extension/background.js"));
  assert.ok(names.includes("aria-linkedin-extension/icons/icon-128.png"));
  assert.ok(!names.includes("aria-linkedin-extension/package.json"), "the Node-only package.json stays out");

  const config = files.get("aria-linkedin-extension/config.js")!.toString();
  assert.match(config, /^export const DEFAULT_ARIA_URL = "https:\/\/aria\.corp\.test";$/m);
  const manifest = JSON.parse(files.get("aria-linkedin-extension/manifest.json")!.toString()) as { host_permissions: string[]; content_scripts: { matches: string[] }[] };
  assert.ok(manifest.host_permissions.includes("https://aria.corp.test/*"));
  assert.ok(!JSON.stringify(manifest).includes("<all_urls>"));
  assert.deepEqual(manifest.content_scripts[0].matches, ["http://localhost/*", "http://127.0.0.1/*"],
    "the https page script is registered at runtime (background.js), never twice");
  const source = readFileSync("extensions/linkedin-bridge/background.js", "utf8");
  assert.equal(files.get("aria-linkedin-extension/background.js")!.toString(), source, "code files are shipped unchanged");

  const local = unzip(buildExtensionZip("http://localhost:3010", false).zip);
  assert.match(local.get("aria-linkedin-extension/config.js")!.toString(), /"http:\/\/localhost:3010"/);
  const localManifest = JSON.parse(local.get("aria-linkedin-extension/manifest.json")!.toString()) as { host_permissions: string[] };
  assert.deepEqual(localManifest.host_permissions, ["https://www.linkedin.com/*", "http://localhost/*", "http://127.0.0.1/*"]);
});

test("the extension reads its default address from config.js only", () => {
  for (const file of ["background.js", "popup.js"]) {
    const source = readFileSync(`extensions/linkedin-bridge/${file}`, "utf8");
    assert.match(source, /import \{ DEFAULT_ARIA_URL \} from "\.\/config\.js";/, file);
    assert.doesNotMatch(source, /const DEFAULT_ARIA_URL =/, file);
  }
  assert.throws(() => packagedConfig("// no address here", "https://x.test"));
});

test("addresses: https or localhost only", () => {
  assert.deepEqual(extensionOrigin("https://aria.corp.test/path?q=1"), { ok: true, origin: "https://aria.corp.test", https: true });
  assert.deepEqual(extensionOrigin("http://127.0.0.1:3010"), { ok: true, origin: "http://127.0.0.1:3010", https: false });
  assert.equal(extensionOrigin("http://10.0.0.5:3010").ok, false);
  assert.equal(extensionOrigin("ftp://aria.corp.test").ok, false);
  assert.equal(extensionOrigin("https://user:pw@aria.corp.test").ok, false);
});

test("the route sets the host the browser used and refuses another one", async () => {
  const request = (path: string, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost:3010${path}`, { headers: { host: "localhost:3010", "x-forwarded-for": crypto.randomUUID(), ...headers } });
  const ok = await GET(request("/api/extension/download"));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "application/zip");
  assert.match(ok.headers.get("content-disposition") ?? "", /attachment; filename="aria-linkedin-extension-\d+\.\d+\.\d+\.zip"/);
  const files = unzip(Buffer.from(await ok.arrayBuffer()));
  assert.match(files.get("aria-linkedin-extension/config.js")!.toString(), /"http:\/\/localhost:3010"/);

  // Behind a TLS proxy the page's own origin gives the scheme back.
  const proxied = await GET(request(`/api/extension/download?origin=${encodeURIComponent("https://aria.corp.test")}`, { "x-forwarded-host": "aria.corp.test" }));
  assert.equal(proxied.status, 200);
  assert.match(unzip(Buffer.from(await proxied.arrayBuffer())).get("aria-linkedin-extension/config.js")!.toString(), /"https:\/\/aria\.corp\.test"/);

  const other = await GET(request(`/api/extension/download?origin=${encodeURIComponent("https://evil.example")}`));
  assert.equal(other.status, 400);
  const plain = await GET(request("/api/extension/download", { "x-forwarded-host": "10.0.0.5:3010" }));
  assert.equal(plain.status, 409);
});

test("version comparison", () => {
  assert.equal(compareVersions("0.5.2", "0.5.3"), -1);
  assert.equal(compareVersions("0.5.10", "0.5.9"), 1);
  assert.equal(compareVersions("1.0", "1.0.0"), 0);
  assert.equal(compareVersions("dev", "0.5.3"), 0);
  assert.equal(extensionOutdated("0.5.2", "0.5.3"), true);
  assert.equal(extensionOutdated("0.5.3", "0.5.3"), false);
  assert.equal(extensionOutdated(null, "0.5.3"), false);
});
