#!/usr/bin/env node
/**
 * Node-import discipline check for the new `src/common/*.js` modules.
 *
 * Assertions:
 * 1. Every module in the final new-module list exists.
 * 2. Every relative import specifier ends with `.js` (Node ESM does not
 *    resolve extensionless paths).
 * 3. No pure common module imports a browser-only package.
 *
 * This is run late in the project (T23) once every module exists, so a missing
 * module is a hard failure. Run with `node --check scripts/check-imports.mjs`
 * to syntax-check the script without executing the assertions.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const commonDir = join(repoRoot, "src", "common");

/** @type {string[]} final list of new pure modules introduced by the plan. */
const REQUIRED_MODULES = [
  "sessionType.js",
  "sessionValidation.js",
  "cloudSyncPlan.js",
  "cloudSyncStateModel.js",
  "providerMeta.js",
  "settingsMigration.js",
  "cloudSyncEngine.js",
  "googleClient.js",
  "needsSync.js",
  "webdavUrl.js",
  "webdavAuthHeader.js",
  "webdavXml.js",
  "webdavClient.js",
  "cloudSyncButtonState.js"
];

/** Packages that make a common module browser-bound (unimportable in Node). */
const FORBIDDEN_PACKAGES = new Set(["webextension-polyfill", "browser-info"]);

const IMPORT_SPECIFIER_PATTERNS = [
  /\bfrom\s*["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\bimport\s*["']([^"']+)["']/g
];

const extractSpecifiers = source => {
  const specifiers = new Set();
  for (const pattern of IMPORT_SPECIFIER_PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(source)) !== null) {
      specifiers.add(match[1]);
    }
  }
  return [...specifiers];
};

const getPackageName = specifier => {
  if (specifier.startsWith("@")) return specifier.split("/").slice(0, 2).join("/");
  return specifier.split("/")[0];
};

const failures = [];

for (const moduleName of REQUIRED_MODULES) {
  const modulePath = join(commonDir, moduleName);
  if (!existsSync(modulePath)) {
    failures.push(`missing module: src/common/${moduleName}`);
    continue;
  }

  const source = readFileSync(modulePath, "utf8");
  const specifiers = extractSpecifiers(source);

  for (const specifier of specifiers) {
    if (specifier.startsWith(".")) {
      if (!specifier.endsWith(".js")) {
        failures.push(
          `src/common/${moduleName}: relative import "${specifier}" must end with .js`
        );
      }
      continue;
    }

    if (specifier.startsWith("node:")) continue;

    const packageName = getPackageName(specifier);
    if (FORBIDDEN_PACKAGES.has(packageName)) {
      failures.push(
        `src/common/${moduleName}: browser-bound import "${specifier}" is not allowed`
      );
    }
  }
}

if (failures.length > 0) {
  console.error(`check-imports: ${failures.length} problem(s) found`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(
  `check-imports: ${REQUIRED_MODULES.length} module(s) present, relative imports use .js, no browser imports`
);
