#!/usr/bin/env node
/**
 * Produce browser QA copies of the built extension without touching src/.
 *
 * The production manifests intentionally do not declare a host permission for
 * the local mock server. This script copies `temp/<browser>` to
 * `test/.qa/<browser>` (gitignored) and adds the test-only host permission to
 * the copy.
 *
 *   node test/build-qa-extension.mjs chrome firefox
 *   node test/build-qa-extension.mjs --all-urls chrome   # fallback pattern
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const QA_ROOT = path.resolve(REPO_ROOT, "test/.qa");
const BROWSERS = ["chrome", "firefox"];
const REQUIRED_HOST_PERMISSION = "http://127.0.0.1/*";
const FALLBACK_HOST_PERMISSION = "<all_urls>";

const parseArgs = argv => {
  const browsers = [];
  const hostPermissions = [];
  let useFallback = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--all-urls") {
      useFallback = true;
    } else if (argument === "--host-permission") {
      hostPermissions.push(argv[index + 1]);
      index += 1;
    } else if (argument.startsWith("--host-permission=")) {
      hostPermissions.push(argument.slice("--host-permission=".length));
    } else if (argument.startsWith("-")) {
      throw new Error(`Unknown argument: ${argument}`);
    } else {
      browsers.push(argument);
    }
  }
  const selected = browsers.length > 0 ? browsers : BROWSERS;
  for (const browser of selected) {
    if (!BROWSERS.includes(browser)) {
      throw new Error(`Unknown browser "${browser}". Use: ${BROWSERS.join(", ")}`);
    }
  }
  const patterns =
    hostPermissions.length > 0
      ? hostPermissions
      : [useFallback ? FALLBACK_HOST_PERMISSION : REQUIRED_HOST_PERMISSION];
  return { browsers: selected, patterns };
};

const writeManifest = async (target, patterns) => {
  const manifestPath = path.join(target, "manifest.json");
  const raw = await fs.readFile(manifestPath, "utf8");
  const manifest = JSON.parse(raw);
  const existing = Array.isArray(manifest.host_permissions) ? manifest.host_permissions : [];
  manifest.host_permissions = [...new Set([...existing, ...patterns])];
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest.host_permissions;
};

const buildQAExtension = async ({ browsers, patterns }) => {
  const results = [];
  for (const browser of browsers) {
    const source = path.resolve(REPO_ROOT, "temp", browser);
    const target = path.resolve(QA_ROOT, browser);
    const sourceManifest = path.join(source, "manifest.json");
    try {
      await fs.access(sourceManifest);
    } catch {
      throw new Error(
        `Missing ${path.relative(REPO_ROOT, sourceManifest)}; run "npm run build" first.`
      );
    }
    await fs.rm(target, { recursive: true, force: true });
    await fs.mkdir(target, { recursive: true });
    await fs.cp(source, target, { recursive: true });
    const hostPermissions = await writeManifest(target, patterns);
    results.push({ browser, target, hostPermissions });
  }
  return results;
};

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const results = await buildQAExtension(options);
    for (const result of results) {
      process.stdout.write(
        `QA_EXTENSION ${result.browser}=${result.target} host_permissions=${JSON.stringify(
          result.hostPermissions
        )}\n`
      );
    }
  } catch (error) {
    process.stderr.write(`build-qa-extension: ${error.message}\n`);
    process.exit(1);
  }
}

export { buildQAExtension, REQUIRED_HOST_PERMISSION, FALLBACK_HOST_PERMISSION };
