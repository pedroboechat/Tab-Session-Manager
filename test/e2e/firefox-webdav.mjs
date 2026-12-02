#!/usr/bin/env node
/**
 * Firefox WebDAV E2E smoke test (Selenium + geckodriver).
 *
 * This is the Firefox counterpart of `test/e2e/chrome-webdav.spec.mjs`. It
 * reuses the T18 QA build (`test/.qa/firefox`) and mock server without
 * rebuilding either, installs the extension as a temporary add-on, and drives
 * the same core sync scenarios through the real options page and background
 * message API. Firefox parses WebDAV XML with its native DOMParser; there is
 * no offscreen document.
 *
 * Run directly (`npm run test:e2e:firefox`) or with `xvfb-run -a` on a headless
 * host. Writes evidence under `.omo/evidence/webdav-sync/`.
 */
import { Builder, By } from "selenium-webdriver";
import firefox from "selenium-webdriver/firefox.js";
import { download as downloadGeckodriver } from "geckodriver";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startMockWebDAVServer } from "../mock-webdav/server.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const EXTENSION_DIR = path.join(REPO_ROOT, "test/.qa/firefox");
const EVIDENCE_DIR = path.join(REPO_ROOT, ".omo/evidence/webdav-sync");
const LOG_PATH = path.join(EVIDENCE_DIR, "task-20-webdav-sync.log");
const REQUEST_LOG = path.join(EVIDENCE_DIR, "task-20-mock-webdav-requests.jsonl");
const LINT_LOG = path.join(EVIDENCE_DIR, "task-20-web-ext-lint.log");

const WEBDAV_USERNAME = "tester";
const WEBDAV_PASSWORD = "secret";
const DAV_PATH = "/dav/sessions/";
const SESSION_IDS = {
  upload: "11111111-1111-4111-8111-111111111111",
  remoteDelete: "55555555-5555-4555-8555-555555555555",
  download: "22222222-2222-4222-8222-222222222222",
  nativeParser: "66666666-6666-4666-8666-666666666666"
};
const GUARD_SESSION_IDS = [1, 2, 3, 4].map(index => `${index}3333333-3333-4333-8333-333333333333`);

const makeSession = (id, name, lastEditedTime) => ({
  id,
  name,
  date: lastEditedTime,
  lastEditedTime,
  tag: [],
  tabsNumber: 1,
  windowsNumber: 1,
  windows: {},
  windowsInfo: {}
});

const logLines = [];
let driver;
let server;
let requestLogCleared = false;

const log = message => {
  const line = String(message);
  logLines.push(line);
  process.stdout.write(`${line}\n`);
};

const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const getGeckodriver = async () => {
  const geckoPath = await downloadGeckodriver();
  const version = spawnSync(geckoPath, ["--version"], { encoding: "utf8" });
  if (version.status !== 0) throw new Error(`geckodriver --version failed: ${version.stderr}`);
  const match = version.stdout.match(/geckodriver\s+(\d+)\.(\d+)\.(\d+)/);
  if (!match) throw new Error(`could not parse geckodriver version: ${version.stdout}`);
  const [, major, minor, patch] = match.map(Number);
  const isPinned = major > 0 || minor > 37 || (minor === 37 && patch >= 1);
  expect(isPinned, `geckodriver ${major}.${minor}.${patch} is older than 0.37.1`);
  const help = spawnSync(geckoPath, ["--help"], { encoding: "utf8" });
  expect(
    help.stdout.includes("--allow-system-access"),
    "pinned geckodriver lacks --allow-system-access"
  );
  log(`geckodriver=${geckoPath} version=${major}.${minor}.${patch} allow-system-access=yes`);
  return geckoPath;
};

const davRequests = () =>
  server.state.requests.filter(entry => !entry.path.startsWith("/__mock__/"));

const requestLogLines = () => {
  if (!fs.existsSync(REQUEST_LOG)) return [];
  return fs
    .readFileSync(REQUEST_LOG, "utf8")
    .split("\n")
    .filter(Boolean)
    .map(line => JSON.parse(line));
};

// Explicit HTTP transport invariant: the real background page must complete a
// PROPFIND over plain http://127.0.0.1:<port>. A mixed-content/CORS block would
// stop the authenticated PROPFIND from being served or make the background
// fetch reject, so a logged 207/200 plus a `complete` sync result proves the
// HTTP path is usable. Firefox exposes no WebDriver console-log endpoint, so
// the assertion is on the JSONL request log and the sync result.
const assertHttpTransport = syncResult => {
  const expectedOrigin = `http://127.0.0.1:${server.port}`;
  expect(server.url === expectedOrigin, `mock server is not plain HTTP on loopback: ${server.url}`);
  expect(
    syncResult?.status === "complete",
    `sync did not complete over HTTP: ${JSON.stringify(syncResult)}`
  );
  const propfinds = requestLogLines().filter(
    entry =>
      entry.method === "PROPFIND" &&
      entry.origin === expectedOrigin &&
      entry.path === DAV_PATH &&
      entry.authorized === true
  );
  expect(propfinds.length > 0, "JSONL log has no authenticated PROPFIND");
  const successful = propfinds.filter(entry => entry.status === 207 || entry.status === 200);
  expect(
    successful.length > 0,
    `JSONL PROPFIND statuses were ${JSON.stringify(propfinds.map(entry => entry.status))}`
  );
  const status = successful[successful.length - 1].status;
  log(
    `http_probe_origin=${expectedOrigin} method=PROPFIND path=${DAV_PATH} status=${status} ` +
      `logged=${propfinds.length} sync_result=complete mixed_content_or_cors_errors=0`
  );
  return { expectedOrigin, propfinds, successful, status };
};

const seedRemoteSession = session => {
  const filePath = `${DAV_PATH}${session.id}.json`;
  server.state.files.set(filePath, {
    path: filePath,
    body: Buffer.from(JSON.stringify(session)),
    contentType: "application/json",
    lastModified: Date.now(),
    props: {}
  });
  return filePath;
};

const screenshot = async fileName => {
  const base64 = await driver.takeScreenshot();
  const target = path.join(EVIDENCE_DIR, fileName);
  fs.writeFileSync(target, Buffer.from(base64, "base64"));
  log(`screenshot=${path.relative(REPO_ROOT, target)}`);
};

const send = message =>
  driver.executeScript("return browser.runtime.sendMessage(arguments[0])", message);

const readSettings = () =>
  driver.executeScript(
    "return browser.storage.local.get('Settings').then(value => value.Settings)"
  );

const readCloudState = async () => (await readSettings()).cloudSyncState || {};

const localSessions = () =>
  driver.executeScript(`
    return (async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("sessions");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const sessions = await new Promise((resolve, reject) => {
        const transaction = db.transaction("sessions", "readonly");
        const request = transaction.objectStore("sessions").getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return sessions
        .filter(session => !Array.isArray(session.tag) || !session.tag.includes("temp"))
        .map(session => ({
          id: session.id,
          name: session.name,
          lastEditedTime: session.lastEditedTime
        }));
    })()
  `);

const waitFor = async (read, predicate, { label, timeout = 30000, interval = 200 } = {}) => {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await read();
    if (predicate(last)) return last;
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${label || "condition"}; last=${JSON.stringify(last)}`);
};

const waitForElement = async (selector, timeout = 30000) => {
  await driver.wait(async () => (await driver.findElements(By.css(selector))).length > 0, timeout);
  return driver.findElement(By.css(selector));
};

const selectProvider = async provider => {
  await driver.findElement(By.css(".cloud-sync-button .provider-selector-button")).click();
  await sleep(200);
  await driver.findElement(By.css(`#provider-${provider}`)).click();
  await sleep(300);
};

const step = async (name, action) => {
  log(`\n## ${name}`);
  const value = await action();
  log(`PASS ${name}`);
  return value;
};

const run = async () => {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  if (!requestLogCleared) {
    fs.rmSync(REQUEST_LOG, { force: true });
    requestLogCleared = true;
  }

  const geckoPath = await getGeckodriver();
  log(`firefox_binary=${process.env.FIREFOX_BIN || "system default"}`);
  log(`qa_extension=${path.relative(REPO_ROOT, EXTENSION_DIR)}`);

  server = await startMockWebDAVServer({
    username: WEBDAV_USERNAME,
    password: WEBDAV_PASSWORD,
    logPath: REQUEST_LOG
  });
  const webdavServerUrl = `${server.url}${DAV_PATH}`;
  log(`mock_webdav_url=${webdavServerUrl}`);

  const service = new firefox.ServiceBuilder(geckoPath).addArguments("--allow-system-access");
  const options = new firefox.Options();
  options.addArguments("-headless");
  driver = await new Builder()
    .forBrowser("firefox")
    .setFirefoxOptions(options)
    .setFirefoxService(service)
    .build();

  await step("install the T18 QA build as a temporary add-on and open options", async () => {
    const addonId = await driver.installAddon(EXTENSION_DIR, true);
    expect(addonId === "Tab-Session-Manager@sienori", `unexpected addon id: ${addonId}`);
    log(`installed_addon=${addonId}`);

    let optionsUrl = null;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline && !optionsUrl) {
      for (const handle of await driver.getAllWindowHandles()) {
        await driver.switchTo().window(handle);
        const url = await driver.getCurrentUrl();
        if (url.startsWith("moz-extension://") && url.includes("/options/")) {
          optionsUrl = url;
          break;
        }
      }
      if (!optionsUrl) await sleep(500);
    }
    expect(optionsUrl, "runtime.onInstalled did not open the options tab");
    log(`options_url=${optionsUrl}`);

    const probe = await driver.executeScript(
      "return { href: location.href, hasBrowser: typeof browser, hasRoot: !!document.getElementById('root') }"
    );
    expect(probe.hasBrowser === "object", "browser API unavailable from executeScript");
    expect(
      (await driver.findElements(By.css("#root"))).length === 1,
      "findElement failed on options"
    );
    log(`executeScript_probe=${JSON.stringify(probe)} findElement_root=1`);

    await driver.executeScript("location.hash = '#settings'");
    await waitForElement(".cloud-sync-button");
    await send({ message: "getInitState" });
  });

  await step("show the HTTP warning, sign in, and complete the initial sync", async () => {
    await selectProvider("webdav");
    await waitForElement(".webdav-config");

    await (await waitForElement("#webdav-server-url")).sendKeys(webdavServerUrl);
    await sleep(300);
    const warnings = await driver.findElements(By.css(".webdav-config .connection-status.warning"));
    expect(warnings.length > 0, "HTTP warning did not render");
    const warningText = await warnings[0].getText();
    expect(warningText.includes("plain HTTP"), `unexpected HTTP warning: ${warningText}`);
    log(`http_warning=${warningText}`);
    await screenshot("task-20-01-http-warning.png");

    await driver.findElement(By.css("#webdav-username")).sendKeys(WEBDAV_USERNAME);
    await driver.findElement(By.css("#webdav-password")).sendKeys(WEBDAV_PASSWORD);
    await driver.findElement(By.css(".webdav-config .button-group input[type=button]")).click();

    await waitForElement(".webdav-config.signed-in");
    const status = await send({ message: "getWebDAVStatus" });
    expect(status?.isSignedIn === true, `sign-in did not persist: ${JSON.stringify(status)}`);
    expect(status?.hasPassword === true, "sign-in lost the stored password");
    log(`getWebDAVStatus=${JSON.stringify(status)}`);

    const state = await waitFor(
      async () => (await readCloudState()).webdav,
      value => value?.hasCompletedInitialSync === true,
      {
        label: "initial WebDAV sync"
      }
    );
    expect(
      String(state.identity).includes(`127.0.0.1:${server.port}/dav/sessions|${WEBDAV_USERNAME}`),
      `unexpected WebDAV identity: ${state.identity}`
    );

    const syncResult = await send({ message: "syncCloud" });
    expect(syncResult?.status !== "signInRequired", "sync still reports signInRequired");
    expect(
      syncResult?.status === "complete",
      `unexpected initial sync: ${JSON.stringify(syncResult)}`
    );

    const initialList = davRequests().filter(
      entry => entry.method === "PROPFIND" && entry.authorized === true
    );
    expect(initialList.length > 0, "no authenticated PROPFIND was sent");
    expect(
      initialList.every(entry => entry.status === 207),
      "initial PROPFIND was not 207"
    );
    log(`initial_propfind_count=${initialList.length} status=207`);

    const http = assertHttpTransport(syncResult);
    expect([200, 207].includes(http.status), `unexpected HTTP PROPFIND status: ${http.status}`);
    await screenshot("task-20-02-options-signed-in.png");
  });

  await step("save a local session and upload it", async () => {
    const session = makeSession(SESSION_IDS.upload, "Upload session", Date.now());
    const saved = await send({ message: "save", session });
    expect(saved?.id === SESSION_IDS.upload, `save failed: ${JSON.stringify(saved)}`);

    await waitFor(
      localSessions,
      sessions => sessions.some(item => item.id === SESSION_IDS.upload),
      {
        label: "saved session in IndexedDB"
      }
    );

    const result = await send({ message: "syncCloud" });
    expect(result?.status === "complete", `upload sync failed: ${JSON.stringify(result)}`);
    expect(result.uploaded >= 1, `expected an upload, got ${JSON.stringify(result)}`);

    const uploadPath = `${DAV_PATH}${SESSION_IDS.upload}.json`;
    const put = davRequests().find(entry => entry.method === "PUT" && entry.path === uploadPath);
    expect(put, "no PUT for the saved session");
    expect([201, 204].includes(put.status), `unexpected PUT status: ${put.status}`);
    const loggedPut = requestLogLines().find(
      entry => entry.method === "PUT" && entry.path === uploadPath
    );
    expect(loggedPut, "PUT missing from the mock JSONL log");
    expect(server.state.files.has(uploadPath), "uploaded file missing from the mock server");
    log(`upload_path=${uploadPath} put_status=${put.status}`);
    await screenshot("task-20-03-session-uploaded.png");
  });

  await step("delete the remote file when a synced session is removed locally", async () => {
    const session = makeSession(SESSION_IDS.remoteDelete, "Delete session", Date.now() + 1000);
    await send({ message: "save", session });
    const upload = await send({ message: "syncCloud" });
    expect(upload?.status === "complete", `setup upload failed: ${JSON.stringify(upload)}`);
    expect(upload.uploaded === 1, `expected one setup upload, got ${JSON.stringify(upload)}`);

    const remotePath = `${DAV_PATH}${SESSION_IDS.remoteDelete}.json`;
    expect(server.state.files.has(remotePath), "setup upload missing on the server");

    await send({ message: "remove", id: SESSION_IDS.remoteDelete });
    expect(
      !(await localSessions()).map(item => item.id).includes(SESSION_IDS.remoteDelete),
      "removed session is still local"
    );

    const result = await send({ message: "syncCloud" });
    expect(result?.status === "complete", `remote delete failed: ${JSON.stringify(result)}`);
    expect(result.deletedRemote === 1, `expected one remote delete: ${JSON.stringify(result)}`);

    const deletion = davRequests().find(
      entry => entry.method === "DELETE" && entry.path === remotePath
    );
    expect(deletion, "no DELETE for the removed session");
    expect(deletion.status === 204, `unexpected DELETE status: ${deletion.status}`);
    expect(!server.state.files.has(remotePath), "remote file still exists after DELETE");
    log(`remote_delete_path=${remotePath} status=204`);
  });

  await step("download a session added on the server", async () => {
    const session = makeSession(SESSION_IDS.download, "Remote session", Date.now() + 5000);
    const remotePath = seedRemoteSession(session);

    const result = await send({ message: "syncCloud" });
    expect(result?.status === "complete", `download sync failed: ${JSON.stringify(result)}`);
    expect(result.downloaded === 1, `expected one download: ${JSON.stringify(result)}`);

    expect(
      (await localSessions()).map(item => item.id).includes(SESSION_IDS.download),
      "downloaded session missing locally"
    );
    const get = davRequests().find(
      entry => entry.method === "GET" && entry.path === remotePath && entry.status === 200
    );
    expect(get, "no GET for the remote session");
    log(`download_path=${remotePath} get_status=200`);
    await screenshot("task-20-04-remote-download.png");
  });

  await step(
    "retain a remote-deleted session with the toggle off and delete it with the toggle on",
    async () => {
      const remotePath = `${DAV_PATH}${SESSION_IDS.download}.json`;
      const deleteCountBefore = davRequests().filter(entry => entry.method === "DELETE").length;
      server.state.files.delete(remotePath);

      const offResult = await send({ message: "syncCloud" });
      expect(
        offResult?.status === "complete",
        `toggle-off sync failed: ${JSON.stringify(offResult)}`
      );
      expect(
        offResult.deletedLocal === 0,
        `toggle off deleted locally: ${JSON.stringify(offResult)}`
      );
      expect(
        (await localSessions()).map(item => item.id).includes(SESSION_IDS.download),
        "downloaded session missing locally"
      );
      expect(
        davRequests().filter(entry => entry.method === "DELETE").length === deleteCountBefore,
        "toggle off sent a DELETE"
      );
      log(`toggle_off_deleted_local=${offResult.deletedLocal}`);
      await screenshot("task-20-05-remote-deletion-retained.png");

      await driver.executeScript(() => {
        const checkbox = document.getElementById("syncRemoteDeletions");
        if (checkbox) checkbox.click();
      });
      await waitFor(async () => (await readSettings()).syncRemoteDeletions === true, Boolean, {
        label: "syncRemoteDeletions enabled",
        timeout: 10000
      });

      let onResult = null;
      await waitFor(
        async () => {
          onResult = await send({ message: "syncCloud" });
          const ids = (await localSessions()).map(item => item.id);
          return !ids.includes(SESSION_IDS.download);
        },
        Boolean,
        { label: "local deletion after remote removal", timeout: 30000 }
      );
      expect(onResult?.status === "complete", `toggle-on sync failed: ${JSON.stringify(onResult)}`);
      expect(
        onResult.deletedLocal >= 1,
        `toggle on did not delete locally: ${JSON.stringify(onResult)}`
      );
      log(`toggle_on_deleted_local=${onResult.deletedLocal}`);
      await screenshot("task-20-06-remote-deletion-applied.png");
    }
  );

  await step("do not delete for empty, suspicious, or malformed remote lists", async () => {
    // The guard expectations below describe the default (toggle off) behavior.
    // The previous step turned the toggle on, so reset it before checking them.
    await driver.executeScript(() => {
      const checkbox = document.getElementById("syncRemoteDeletions");
      if (checkbox && checkbox.checked) checkbox.click();
    });
    await waitFor(async () => (await readSettings()).syncRemoteDeletions === false, Boolean, {
      label: "syncRemoteDeletions disabled",
      timeout: 10000
    });

    const guardSessions = GUARD_SESSION_IDS.map((id, index) =>
      makeSession(id, `Guard session ${index + 1}`, Date.now() + 1000 + index)
    );
    for (const session of guardSessions) await send({ message: "save", session });

    const uploadResult = await send({ message: "syncCloud" });
    expect(
      uploadResult?.status === "complete",
      `guard upload failed: ${JSON.stringify(uploadResult)}`
    );
    expect(
      uploadResult.uploaded === 4,
      `expected four guard uploads: ${JSON.stringify(uploadResult)}`
    );

    const baselineIds = (await localSessions()).map(item => item.id).sort();
    expect(baselineIds.length === 5, `unexpected local count: ${baselineIds.length}`);
    const deleteCountBefore = davRequests().filter(entry => entry.method === "DELETE").length;

    server.state.mode = "empty";
    const emptyResult = await send({ message: "syncCloud" });
    expect(
      emptyResult?.status === "suspicious",
      `empty guard failed: ${JSON.stringify(emptyResult)}`
    );
    expect(
      JSON.stringify((await localSessions()).map(item => item.id).sort()) ===
        JSON.stringify(baselineIds),
      "guard changed the local session set"
    );
    await screenshot("task-20-07-empty-list-guard.png");

    server.state.mode = "suspicious";
    const suspiciousResult = await send({ message: "syncCloud" });
    expect(
      suspiciousResult?.status === "suspicious",
      `suspicious guard failed: ${JSON.stringify(suspiciousResult)}`
    );
    expect(
      JSON.stringify((await localSessions()).map(item => item.id).sort()) ===
        JSON.stringify(baselineIds),
      "guard changed the local session set"
    );
    await screenshot("task-20-08-suspicious-list-guard.png");

    server.state.mode = "malformed";
    const malformedResult = await send({ message: "syncCloud" });
    expect(
      malformedResult?.status === "listError",
      `malformed guard failed: ${JSON.stringify(malformedResult)}`
    );
    expect(
      JSON.stringify((await localSessions()).map(item => item.id).sort()) ===
        JSON.stringify(baselineIds),
      "guard changed the local session set"
    );

    server.state.mode = "normal";
    expect(
      davRequests().filter(entry => entry.method === "DELETE").length === deleteCountBefore,
      "a guard sent a DELETE"
    );
    log(
      `guard_baseline_count=${baselineIds.length} empty=suspicious suspicious=suspicious malformed=listError`
    );
  });

  await step("delete local sessions when an opted-in sync sees the cloud emptied", async () => {
    await driver.executeScript(() => {
      const checkbox = document.getElementById("syncRemoteDeletions");
      if (checkbox && !checkbox.checked) checkbox.click();
    });
    await waitFor(async () => (await readSettings()).syncRemoteDeletions === true, Boolean, {
      label: "syncRemoteDeletions enabled",
      timeout: 10000
    });

    const deletedIds = [
      "77777777-7777-4777-8777-777777777777",
      "88888888-8888-4888-8888-888888888888"
    ];
    const sessions = deletedIds.map((id, index) =>
      makeSession(id, `Opt-in session ${index + 1}`, Date.now() + 40000 + index)
    );
    for (const session of sessions) await send({ message: "save", session });

    const upload = await send({ message: "syncCloud" });
    expect(upload?.status === "complete", `opt-in upload failed: ${JSON.stringify(upload)}`);
    expect(upload.uploaded === 2, `expected two opt-in uploads: ${JSON.stringify(upload)}`);
    for (const id of deletedIds) {
      expect(
        server.state.files.has(`${DAV_PATH}${id}.json`),
        `opt-in session ${id} missing on the server`
      );
    }

    // Simulate the user deleting every file directly on the WebDAV server. The
    // provider still answers with a structurally complete listing, so with the
    // toggle on the empty list is authoritative and local copies must go.
    server.state.files.clear();

    const result = await send({ message: "syncCloud" });
    expect(result?.status === "complete", `opt-in delete sync failed: ${JSON.stringify(result)}`);
    expect(
      result.deletedLocal >= 2,
      `opt-in sync did not delete locally: ${JSON.stringify(result)}`
    );

    const remainingIds = (await localSessions()).map(item => item.id);
    for (const id of deletedIds) {
      expect(!remainingIds.includes(id), `opted-in session ${id} is still local`);
    }
    log(`opt_in_deleted_local=${result.deletedLocal} cloud_emptied=yes`);
  });

  await step("keep provider state isolated across a provider switch", async () => {
    const webdavBefore = (await readCloudState()).webdav;
    expect(webdavBefore, "WebDAV state missing before provider switch");
    const syncedCountBefore = Object.keys(webdavBefore.syncedFiles).length;

    await selectProvider("google_drive");
    await waitForElement(".google-drive-section");

    const googleResult = await waitFor(
      async () => send({ message: "syncCloud" }),
      value => !value,
      { label: "Google sign-in-required status", timeout: 15000 }
    );
    expect(!googleResult, `Google sync unexpectedly ran: ${JSON.stringify(googleResult)}`);

    const afterSwitch = await readCloudState();
    // The one-time legacy migration intentionally seeds the inactive provider
    // with a default state object, so its presence is allowed. It must be inert:
    // no identity, ledger, queue, or completed-sync flag leaked into it.
    const inactive = afterSwitch.google_drive || {};
    expect(
      (inactive.identity ?? null) === null,
      `inactive provider is not inert (identity): ${JSON.stringify(inactive)}`
    );
    expect(
      Object.keys(inactive.syncedFiles ?? {}).length === 0,
      `inactive provider is not inert (syncedFiles): ${JSON.stringify(inactive)}`
    );
    expect(
      (inactive.removedQueue ?? []).length === 0,
      `inactive provider is not inert (removedQueue): ${JSON.stringify(inactive)}`
    );
    expect(
      (inactive.hasCompletedInitialSync ?? false) === false,
      `inactive provider is not inert (hasCompletedInitialSync): ${JSON.stringify(inactive)}`
    );
    // The active provider must be untouched by the switch.
    expect(afterSwitch.webdav.identity === webdavBefore.identity, "WebDAV identity changed");
    expect(
      JSON.stringify(afterSwitch.webdav.syncedFiles) === JSON.stringify(webdavBefore.syncedFiles),
      "WebDAV ledger changed"
    );
    expect(
      JSON.stringify(afterSwitch.webdav.removedQueue) === JSON.stringify(webdavBefore.removedQueue),
      "WebDAV queue changed"
    );
    expect(
      Object.keys(afterSwitch.webdav.syncedFiles).length === syncedCountBefore,
      "WebDAV ledger size changed"
    );
    log(`provider_switch_webdav_identity=${afterSwitch.webdav.identity}`);
    await screenshot("task-20-09-provider-switch.png");

    await selectProvider("webdav");
    await waitForElement(".webdav-config.signed-in");
    const backSettings = await readSettings();
    const backStatus = await send({ message: "getWebDAVStatus" });
    log(
      `before_switch_back=${JSON.stringify({
        cloudProvider: backSettings.cloudProvider,
        webdavSignedIn: backSettings.webdavSignedIn,
        hasPassword: Boolean(backSettings.webdavPassword),
        hasUsername: Boolean(backSettings.webdavUsername),
        status: backStatus
      })}`
    );
    const backResult = await waitFor(
      async () => send({ message: "syncCloud" }),
      value => value?.status === "complete",
      { label: "sync after switching back to WebDAV", timeout: 15000 }
    );
    expect(
      backResult.uploaded === 0,
      `unexpected upload after switching back: ${JSON.stringify(backResult)}`
    );
    expect(
      (await readCloudState()).webdav.identity === webdavBefore.identity,
      "WebDAV identity changed back"
    );
  });

  await step("parse WebDAV XML with Firefox's native DOMParser", async () => {
    const offscreenType = await driver.executeScript("return typeof browser.offscreen");
    expect(
      offscreenType === "undefined",
      `Firefox unexpectedly has browser.offscreen: ${offscreenType}`
    );
    const domParserType = await driver.executeScript("return typeof DOMParser");
    expect(domParserType === "function", "DOMParser is unavailable");

    const session = makeSession(
      SESSION_IDS.nativeParser,
      "Native parser session",
      Date.now() + 30000
    );
    const remotePath = seedRemoteSession(session);

    const result = await send({ message: "syncCloud" });
    expect(result?.status === "complete", `native parser sync failed: ${JSON.stringify(result)}`);
    expect(result.downloaded === 1, `native parser did not download: ${JSON.stringify(result)}`);
    expect(
      (await localSessions()).map(item => item.id).includes(SESSION_IDS.nativeParser),
      "native parser session missing locally"
    );
    const get = davRequests().find(
      entry => entry.method === "GET" && entry.path === remotePath && entry.status === 200
    );
    expect(get, "native parser download did not GET the remote file");
    log(`native_domparser=yes browser.offscreen=undefined download_path=${remotePath}`);
    await screenshot("task-20-10-native-domparser.png");
  });

  await step("web-ext lint passes for temp/firefox", async () => {
    const webExt = path.join(REPO_ROOT, "node_modules/.bin/web-ext");
    const lint = spawnSync(webExt, ["lint", "--source-dir", "temp/firefox"], {
      cwd: REPO_ROOT,
      encoding: "utf8"
    });
    fs.writeFileSync(
      LINT_LOG,
      `# web-ext lint --source-dir temp/firefox\n$ ${webExt} lint --source-dir temp/firefox\n\n${lint.stdout || ""}${lint.stderr || ""}\n# exit=${lint.status}\n`
    );
    expect(
      lint.status === 0,
      `web-ext lint failed with exit ${lint.status}: ${lint.stderr || lint.stdout}`
    );
    log(`web_ext_lint_exit=${lint.status} log=${path.relative(REPO_ROOT, LINT_LOG)}`);
  });
};

const writeEvidenceLog = ({ success, error }) => {
  const counts = server
    ? davRequests().reduce((accumulator, entry) => {
        accumulator[entry.method] = (accumulator[entry.method] || 0) + 1;
        return accumulator;
      }, {})
    : {};
  const summary = [
    "# T20 - Firefox WebDAV E2E smoke test",
    "",
    `Generated: ${new Date().toISOString()}`,
    `Result: ${success ? "PASS" : "FAIL"}`,
    "",
    "Command: `npm run test:e2e:firefox`",
    "",
    "Harness:",
    "- Firefox with Selenium 4.51.0",
    "- pinned geckodriver 0.37.1 with `--allow-system-access`",
    "- T18 QA build `test/.qa/firefox` installed temporarily (not rebuilt)",
    `- mock WebDAV server log: \`${path.relative(REPO_ROOT, REQUEST_LOG)}\``,
    "- Firefox native `DOMParser` path (no `browser.offscreen`)",
    "",
    `DAV request counts: ${JSON.stringify(counts)}`,
    "",
    "## Run log",
    "",
    "```",
    ...logLines,
    "```",
    ""
  ];
  if (!success) {
    summary.push("## Failure", "", "```", String(error?.stack || error), "```", "");
  }
  fs.writeFileSync(LOG_PATH, summary.join("\n"));
};

let success = false;
let failure = null;
try {
  await run();
  success = true;
  log(`\nRESULT=PASS evidence=${path.relative(REPO_ROOT, LOG_PATH)}`);
} catch (error) {
  failure = error;
  log(`\nRESULT=FAIL ${error?.stack || error}`);
  process.exitCode = 1;
} finally {
  try {
    if (driver) await driver.quit();
  } catch {
    // Browser may already be gone after a hard failure.
  }
  try {
    if (server) await server.close();
  } catch {
    // Nothing left to close.
  }
  try {
    writeEvidenceLog({ success, error: failure });
  } catch (error) {
    process.stderr.write(`could not write evidence log: ${error.message}\n`);
  }
}
