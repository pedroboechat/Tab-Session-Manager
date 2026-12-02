import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MANIFESTS = {
  chrome: path.join(REPO_ROOT, "temp/chrome/manifest.json"),
  firefox: path.join(REPO_ROOT, "temp/firefox/manifest.json")
};

const OPTIONAL_HOSTS = ["https://*/*", "http://*/*"];
const FIREFOX_OPTIONAL_PERMISSIONS = ["https://www.googleapis.com/*", "https://*/*", "http://*/*"];
const PERMISSION_KEYS = [
  "permissions",
  "optional_permissions",
  "host_permissions",
  "optional_host_permissions"
];

const missing = Object.entries(MANIFESTS)
  .filter(([, manifestPath]) => !fs.existsSync(manifestPath))
  .map(([browser, manifestPath]) => `${browser}: ${path.relative(REPO_ROOT, manifestPath)}`);
const skip = missing.length
  ? `built manifests missing (${missing.join(", ")}); run \`npm run build\` first`
  : false;

const readManifest = browser => JSON.parse(fs.readFileSync(MANIFESTS[browser], "utf8"));

test("built manifests parse as objects", { skip }, () => {
  for (const browser of Object.keys(MANIFESTS)) {
    const manifest = readManifest(browser);
    assert.ok(manifest && typeof manifest === "object" && !Array.isArray(manifest));
  }
});

test("production manifests stay at version 7.4.0", { skip }, () => {
  for (const browser of Object.keys(MANIFESTS)) {
    assert.equal(readManifest(browser).version, "7.4.0", `${browser} version drifted`);
  }
});

test("Chrome declares the exact optional host and tabGroups permissions", { skip }, () => {
  const manifest = readManifest("chrome");
  assert.deepEqual(manifest.optional_host_permissions, OPTIONAL_HOSTS);
  assert.deepEqual(manifest.optional_permissions, ["tabGroups"]);
});

test(
  "Firefox keeps scheme-wide optional hosts and the legacy permission fallback",
  { skip },
  () => {
    const manifest = readManifest("firefox");
    assert.deepEqual(manifest.optional_host_permissions, OPTIONAL_HOSTS);
    assert.deepEqual(manifest.optional_permissions, FIREFOX_OPTIONAL_PERMISSIONS);
    for (const permission of ["tabGroups", "cookies"]) {
      assert.ok(
        manifest.permissions.includes(permission),
        `Firefox permissions missing "${permission}"`
      );
    }
  }
);

test("production manifests never declare <all_urls>", { skip }, () => {
  for (const browser of Object.keys(MANIFESTS)) {
    const manifest = readManifest(browser);
    assert.ok(
      !JSON.stringify(manifest).includes("<all_urls>"),
      `${browser} manifest contains <all_urls>`
    );
    for (const key of PERMISSION_KEYS) {
      const values = manifest[key] ?? [];
      assert.ok(Array.isArray(values), `${browser} ${key} is not an array`);
      assert.ok(!values.includes("<all_urls>"), `${browser} ${key} contains <all_urls>`);
    }
  }
});
