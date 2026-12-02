#!/usr/bin/env node
/**
 * Split artifact credential scan.
 *
 * Rules:
 *  (a) every dist/*.zip has no credentials.js / .env* entry;
 *  (b) copiedSource-*.zip and temp/copiedSource contain neither the raw
 *      src/credentials.js content nor any non-OAuth credential-like literal
 *      from that file (e.g. the WebDAV app-password comment);
 *  (c) compiled Chrome/Firefox bundles may contain only the exact OAuth
 *      clientId/clientSecret values from src/credentials.js;
 *  (d) placeholders (xxx, test, empty) are skipped and values are never printed;
 *  (e) a self-test injects a non-OAuth literal into a fake bundle and expects
 *      the scanner to reject it.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const DIST = path.join(ROOT, "dist");
const TEMP = path.join(ROOT, "temp");
const CREDENTIALS_FILE = path.join(ROOT, "src", "credentials.js");

const PLACEHOLDER_RE = /^(xxx|test)$/i;
const COMMON_WEBDAV_SEGMENTS = new Set([
  "remote.php",
  "index.php",
  "status.php",
  "public.php",
  "webdav",
  "dav",
  "files",
  "apps",
  "ocs"
]);
const COMMON_WORDS = new Set([
  "password",
  "passwd",
  "username",
  "secret",
  "secrets",
  "token",
  "apikey",
  "api_key",
  "credential",
  "credentials",
  "clientid",
  "clientsecret",
  "webdav",
  "nextcloud",
  "owncloud",
  "account",
  "example",
  "comment",
  "https",
  "http"
]);

const isPlaceholder = (value) => {
  const trimmed = value.trim();
  return trimmed.length === 0 || PLACEHOLDER_RE.test(trimmed);
};

const normalize = (text) => text.replace(/\r\n/g, "\n");

const isForbiddenArtifactName = (name) => {
  const base = path.posix.basename(name).toLowerCase();
  return base === "credentials.js" || base.startsWith(".env");
};

const addCandidate = (value, profile) => {
  const trimmed = value.trim();
  if (isPlaceholder(trimmed)) return;
  if (profile.allowedOAuth.has(trimmed)) return;
  // A literal that already exists elsewhere in src/ is a product constant
  // (e.g. the extension name in a sample URL), not a secret from this file.
  if (profile.knownSourceText.includes(trimmed)) return;
  profile.nonOAuthSecrets.add(trimmed);
};

/** Extract OAuth values plus non-OAuth credential-like literals. Never logged. */
const readCredentialProfile = () => {
  const profile = {
    exists: fs.existsSync(CREDENTIALS_FILE),
    rawNorm: "",
    allowedOAuth: new Set(),
    nonOAuthSecrets: new Set(),
    knownSourceText: ""
  };
  if (!profile.exists) return profile;

  const raw = fs.readFileSync(CREDENTIALS_FILE, "utf8");
  profile.rawNorm = normalize(raw).trim();
  profile.knownSourceText = walk(path.join(ROOT, "src"))
    .filter((file) => path.resolve(file) !== CREDENTIALS_FILE)
    .map((file) => normalize(fs.readFileSync(file).toString("latin1")))
    .join("\n");

  for (const line of raw.split(/\r?\n/)) {
    const assignment = line.match(
      /^\s*export\s+const\s+([A-Za-z0-9_$]+)\s*=\s*(["'`])([\s\S]*)\2\s*;?\s*$/
    );
    if (assignment) {
      const [, name, , value] = assignment;
      if (name === "clientId" || name === "clientSecret") {
        if (!isPlaceholder(value)) profile.allowedOAuth.add(value);
      } else {
        addCandidate(value, profile);
      }
      continue;
    }

    const withoutUrls = line.replace(/https?:\/\/\S+/g, " ");
    for (const match of line.matchAll(/https?:\/\/\S+/g)) {
      let url;
      try {
        url = new URL(match[0]);
      } catch {
        continue;
      }
      for (const part of [url.username, url.password]) {
        if (part.length >= 6) {
          addCandidate(part, profile);
        }
      }
      for (const segment of url.pathname.split("/")) {
        if (segment.length >= 8 && !COMMON_WEBDAV_SEGMENTS.has(segment.toLowerCase())) {
          addCandidate(segment, profile);
        }
      }
    }
    for (const match of withoutUrls.matchAll(/(["'`])([^"'`]{6,})\1/g)) {
      addCandidate(match[2], profile);
    }
    for (const match of withoutUrls.matchAll(/[^\s"'`]+/g)) {
      const token = match[0].replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9._~+-]+$/g, "");
      if (token.length < 8 || !/[A-Za-z0-9]/.test(token)) continue;
      if (COMMON_WORDS.has(token.toLowerCase())) continue;
      addCandidate(token, profile);
    }
  }
  return profile;
};

/** Returns rule labels only; secret values are never returned or printed. */
const findContentViolations = (text, profile, { checkRawContent }) => {
  const reasons = [];
  if (checkRawContent && profile.rawNorm.length > 0 && text.includes(profile.rawNorm)) {
    reasons.push("raw-credentials-file-content");
  }
  let index = 0;
  for (const secret of profile.nonOAuthSecrets) {
    index += 1;
    if (text.includes(secret)) reasons.push(`non-oauth-credential-literal#${index}`);
  }
  return reasons;
};

const listZipEntries = (zipPath) =>
  execFileSync("unzip", ["-Z1", zipPath], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024
  })
    .split(/\r?\n/)
    .filter(Boolean);

const readZipEntry = (zipPath, entry) =>
  execFileSync("unzip", ["-p", zipPath, entry], {
    maxBuffer: 512 * 1024 * 1024
  }).toString("latin1");

const walk = (dir, files = []) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (entry.isFile()) files.push(full);
  }
  return files;
};

const scanZip = (zipPath, profile, { checkRawContent }) => {
  const violations = [];
  const entries = listZipEntries(zipPath);
  for (const entry of entries) {
    if (isForbiddenArtifactName(entry)) {
      violations.push(`${entry} :: forbidden-credential-file-entry`);
    }
  }
  for (const entry of entries) {
    if (entry.endsWith("/")) continue;
    const text = readZipEntry(zipPath, entry);
    for (const reason of findContentViolations(text, profile, { checkRawContent })) {
      violations.push(`${entry} :: ${reason}`);
    }
  }
  return { entries: entries.filter((entry) => !entry.endsWith("/")).length, violations };
};

const scanDirectory = (dir, profile, { checkRawContent }) => {
  const violations = [];
  const files = walk(dir);
  for (const file of files) {
    const relative = path.relative(dir, file).split(path.sep).join("/");
    if (isForbiddenArtifactName(relative)) {
      violations.push(`${relative} :: forbidden-credential-file-entry`);
    }
    const text = fs.readFileSync(file).toString("latin1");
    for (const reason of findContentViolations(text, profile, { checkRawContent })) {
      violations.push(`${relative} :: ${reason}`);
    }
  }
  return { files: files.length, violations };
};

const runSelfTest = (profile) => {
  const hasRealLiteral = profile.nonOAuthSecrets.size > 0;
  const injected = hasRealLiteral
    ? [...profile.nonOAuthSecrets][0]
    : "selftestSyntheticNonOAuthLiteral9f3c";
  const testProfile = hasRealLiteral
    ? profile
    : { ...profile, nonOAuthSecrets: new Set([injected]) };

  const allowedSample = [...profile.allowedOAuth][0] ?? "xxx";
  const cleanReasons = findContentViolations(
    `const oauth = ${JSON.stringify(allowedSample)};`,
    testProfile,
    { checkRawContent: false }
  );
  if (cleanReasons.length > 0) {
    throw new Error(`self-test false positive on allowed OAuth sample: ${cleanReasons.join(", ")}`);
  }

  const injectedReasons = findContentViolations(
    `const leaked = ${JSON.stringify(injected)};`,
    testProfile,
    { checkRawContent: false }
  );
  if (injectedReasons.length === 0) {
    throw new Error("self-test failed: injected non-OAuth literal was not detected");
  }

  if (!isForbiddenArtifactName("fake/src/credentials.js")) {
    throw new Error("self-test failed: credentials.js entry name was not rejected");
  }
  if (!isForbiddenArtifactName("fake/.env.production")) {
    throw new Error("self-test failed: .env entry name was not rejected");
  }
  return hasRealLiteral ? "injected real non-OAuth literal detected" : "synthetic marker detected";
};

const main = () => {
  const profile = readCredentialProfile();
  const selfTest = runSelfTest(profile);

  if (!fs.existsSync(DIST)) {
    throw new Error("dist/ does not exist; run npm run build first");
  }
  const zips = fs
    .readdirSync(DIST)
    .filter((name) => name.endsWith(".zip"))
    .sort();
  if (zips.length === 0) {
    throw new Error("no dist/*.zip artifacts found; run npm run build first");
  }
  for (const pattern of [
    /^tab_session_manager-for-chrome-.*\.zip$/,
    /^tab_session_manager-for-firefox-.*\.zip$/,
    /^copiedSource-.*\.zip$/
  ]) {
    if (!zips.some((name) => pattern.test(name))) {
      throw new Error(`missing expected artifact matching ${pattern}`);
    }
  }

  const violations = [];
  for (const zip of zips) {
    const isCopiedSource = /^copiedSource-.*\.zip$/.test(zip);
    const { entries, violations: found } = scanZip(path.join(DIST, zip), profile, {
      checkRawContent: isCopiedSource
    });
    violations.push(...found.map((violation) => `dist/${zip} :: ${violation}`));
    console.log(`zip dist/${zip}: entries=${entries} violations=${found.length}`);
  }

  if (fs.existsSync(TEMP)) {
    const directories = [
      ["temp/copiedSource", true],
      ["temp/chrome", false],
      ["temp/firefox", false]
    ];
    for (const [relative, checkRawContent] of directories) {
      const dir = path.join(ROOT, relative);
      if (!fs.existsSync(dir)) continue;
      const { files, violations: found } = scanDirectory(dir, profile, { checkRawContent });
      violations.push(...found.map((violation) => `${relative} :: ${violation}`));
      console.log(`dir ${relative}: files=${files} violations=${found.length}`);
    }
  }

  console.log(
    `credentials: present=${profile.exists} allowedOAuth=${profile.allowedOAuth.size} ` +
      `nonOAuthTracked=${profile.nonOAuthSecrets.size} (values never printed)`
  );
  console.log(`self-test: PASS (${selfTest})`);

  if (violations.length > 0) {
    console.error(`SCAN FAIL: ${violations.length} violation(s)`);
    for (const violation of violations) console.error(` - ${violation}`);
    process.exitCode = 1;
    return;
  }
  console.log(`SCAN PASS: ${zips.length} zip(s) and temp trees clean`);
};

try {
  main();
} catch (error) {
  console.error(`SCAN ERROR: ${error.message}`);
  process.exitCode = 1;
}
