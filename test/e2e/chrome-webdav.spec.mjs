import { test, expect, chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startMockWebDAVServer } from "../mock-webdav/server.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const EXTENSION_DIR = path.join(REPO_ROOT, "test/.qa/chrome");
const EVIDENCE_DIR = path.join(REPO_ROOT, ".omo/evidence/webdav-sync");
const REQUEST_LOG = path.join(EVIDENCE_DIR, "task-19-mock-webdav-requests.jsonl");
const DAV_PATH = "/dav/sessions/";
const TRANSPORT_ERROR_PATTERN = /mixed content|cors|access-control|insecure/i;

const WEBDAV_USERNAME = "tester";
const WEBDAV_PASSWORD = "secret";
const SESSION_IDS = {
  upload: "11111111-1111-4111-8111-111111111111",
  download: "22222222-2222-4222-8222-222222222222",
  remoteDelete: "55555555-5555-4555-8555-555555555555",
  uploadFailure: "44444444-4444-4444-8444-444444444444"
};
const GUARD_SESSION_IDS = [1, 2, 3, 4].map(index => `${index}3333333-3333-4333-8333-333333333333`);

const sleep = (page, ms) => page.waitForTimeout(ms);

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

const ensureChromiumInstalled = () => {
  // `channel: "chromium"` resolves to the Playwright Chromium build. Install
  // on demand instead of failing a fresh checkout.
  if (fs.existsSync(chromium.executablePath())) return;
  execFileSync("npx", ["playwright", "install", "chromium"], { stdio: "inherit" });
};

const unpackedExtensionId = extensionPath => {
  const hash = crypto
    .createHash("sha256")
    .update(fs.realpathSync(extensionPath))
    .digest("hex")
    .slice(0, 32);
  return [...hash].map(char => String.fromCharCode(97 + parseInt(char, 16))).join("");
};

const discoverExtensionId = async context => {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const worker = context.serviceWorkers()[0];
    if (worker) return new URL(worker.url()).host;

    const extensionPage = context
      .pages()
      .find(page => page.url().startsWith("chrome-extension://"));
    if (extensionPage) return new URL(extensionPage.url()).host;

    await new Promise(resolve => setTimeout(resolve, 100));
  }

  // Last resort: unpacked extensions derive their id from the extension path.
  return unpackedExtensionId(EXTENSION_DIR);
};

test.describe.serial("Chrome WebDAV smoke", () => {
  let server;
  let context;
  let page;
  let extensionId;
  let userDataDir;
  let webdavServerUrl;
  const consoleErrors = [];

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

  // Explicit HTTP transport invariant: the real service worker must complete a
  // PROPFIND over plain http://127.0.0.1:<port> and the browser must not report
  // a mixed-content or CORS failure for it. The assertion reads the mock
  // server's JSONL file, not just in-memory state.
  const assertHttpTransport = () => {
    const expectedOrigin = `http://127.0.0.1:${server.port}`;
    expect(webdavServerUrl.startsWith(`${expectedOrigin}${DAV_PATH}`)).toBe(true);

    const propfinds = requestLogLines().filter(
      entry =>
        entry.method === "PROPFIND" &&
        entry.origin === expectedOrigin &&
        entry.path === DAV_PATH &&
        entry.authorized === true
    );
    expect(propfinds.length).toBeGreaterThan(0);
    const successful = propfinds.filter(entry => entry.status === 207 || entry.status === 200);
    expect(successful.length).toBeGreaterThan(0);

    const transportErrors = consoleErrors.filter(message => TRANSPORT_ERROR_PATTERN.test(message));
    expect(transportErrors).toEqual([]);

    const status = successful[successful.length - 1].status;
    console.log(
      `[http-probe] origin=${expectedOrigin} method=PROPFIND path=${DAV_PATH} status=${status} ` +
        `logged=${propfinds.length} mixed_content_or_cors_errors=0`
    );
    return { expectedOrigin, propfinds, successful, status };
  };

  // The offscreen document also listens for runtime messages and replies to
  // unknown ones after one second. Close it before a request so the options
  // page receives the background's reply instead of the offscreen "". Any
  // WebDAV parse recreates the document inside the service worker.
  const closeOffscreen = () =>
    page.evaluate(async () => {
      try {
        if (chrome.offscreen?.closeDocument) await chrome.offscreen.closeDocument();
      } catch {
        // No offscreen document was open.
      }
    });

  const send = async message => {
    await closeOffscreen();
    return page.evaluate(payload => chrome.runtime.sendMessage(payload), message);
  };

  const sendPreservingOffscreen = message =>
    page.evaluate(payload => chrome.runtime.sendMessage(payload), message);

  const readSettings = () =>
    page.evaluate(async () => (await chrome.storage.local.get("Settings")).Settings);

  const readCloudState = async () => (await readSettings()).cloudSyncState || {};

  // Drive checkbox settings through the options UI so the extension's own
  // settings writer persists them. Writing `chrome.storage.local` directly
  // carries the background writer's metadata and is (correctly) ignored as a
  // stale self-echo by the serialized settings store.
  const setCheckbox = async (id, checked) => {
    await page.evaluate(
      ([elementId, nextChecked]) => {
        const checkbox = document.getElementById(elementId);
        if (!checkbox) throw new Error(`missing #${elementId}`);
        if (checkbox.checked !== nextChecked) checkbox.click();
      },
      [id, checked]
    );
    await waitFor(
      async () => Boolean((await readSettings())[id]),
      value => value === checked,
      { label: `${id}=${checked}`, timeout: 10000 }
    );
  };

  const localSessions = () =>
    page.evaluate(async () => {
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
    });

  const waitFor = async (read, predicate, { timeout = 30000, interval = 200, label } = {}) => {
    const deadline = Date.now() + timeout;
    let last;
    while (Date.now() < deadline) {
      last = await read();
      if (predicate(last)) return last;
      await sleep(page, interval);
    }
    throw new Error(`Timed out waiting for ${label || "condition"}; last=${JSON.stringify(last)}`);
  };

  const syncCloud = () => send({ message: "syncCloud" });

  const capture = async (fileName, locator) => {
    if (locator) await locator.scrollIntoViewIfNeeded().catch(() => {});
    await page.screenshot({ path: path.join(EVIDENCE_DIR, fileName) });
  };

  const selectProvider = async provider => {
    await page.locator(".cloud-sync-button .provider-selector-button").click();
    await page.locator(`label[for="provider-${provider}"]`).click();
  };

  const seedRemoteSession = session => {
    const filePath = `/dav/sessions/${session.id}.json`;
    server.state.files.set(filePath, {
      path: filePath,
      body: Buffer.from(JSON.stringify(session)),
      contentType: "application/json",
      lastModified: Date.now(),
      props: {}
    });
    return filePath;
  };

  test.beforeAll(async () => {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    fs.rmSync(REQUEST_LOG, { force: true });

    ensureChromiumInstalled();

    server = await startMockWebDAVServer({
      username: WEBDAV_USERNAME,
      password: WEBDAV_PASSWORD,
      logPath: REQUEST_LOG
    });
    webdavServerUrl = `${server.url}/dav/sessions/`;

    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tsm-chrome-e2e-"));
    context = await chromium.launchPersistentContext(userDataDir, {
      channel: "chromium",
      headless: false,
      args: [
        `--disable-extensions-except=${EXTENSION_DIR}`,
        `--load-extension=${EXTENSION_DIR}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-dev-shm-usage"
      ]
    });

    extensionId = await discoverExtensionId(context);

    page = await context.newPage();
    page.on("console", message => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", error => consoleErrors.push(`pageerror: ${error.message}`));

    await page.goto(`chrome-extension://${extensionId}/options/index.html#settings`);
    await page.waitForSelector(".cloud-sync-button", { timeout: 30000 });
    await send({ message: "getInitState" });
  });

  test.afterAll(async () => {
    try {
      await context?.close();
    } catch {
      // The browser may already be gone after a hard failure.
    }
    try {
      await server?.close();
    } catch {
      // Nothing left to close.
    }
    if (userDataDir) fs.rmSync(userDataDir, { recursive: true, force: true });
  });

  test("selects WebDAV, warns about HTTP, and completes the initial sync", async () => {
    await selectProvider("webdav");
    await page.waitForSelector(".webdav-config");

    // The backup warning is shown for every provider, and the full-width
    // WebDAV form must stay inside the fixed options pane with no horizontal
    // overflow, even when a long server URL is entered.
    const backupWarning = page.locator(".cloud-sync-warning");
    await expect(backupWarning).toBeVisible();
    await expect(backupWarning).toContainText("Back up your sessions");
    await expect(
      page.getByText(
        "Save sessions to Google Drive or your WebDAV server and sync with other computers.",
        { exact: true }
      )
    ).toBeVisible();

    await page.fill("#webdav-server-url", webdavServerUrl);

    const layout = await page.evaluate(() => {
      const form = document.querySelector(".webdav-config");
      const pane = document.querySelector(".contentsArea");
      const input = document.querySelector("#webdav-server-url");
      const formRect = form.getBoundingClientRect();
      const inputRect = input.getBoundingClientRect();
      return {
        viewportOverflow:
          document.documentElement.scrollWidth - document.documentElement.clientWidth,
        paneOverflow: pane ? pane.scrollWidth - pane.clientWidth : 0,
        formOverflow: form.scrollWidth - form.clientWidth,
        inputInsideForm:
          inputRect.left >= formRect.left - 1 && inputRect.right <= formRect.right + 1
      };
    });
    expect(layout.viewportOverflow).toBeLessThanOrEqual(0);
    expect(layout.paneOverflow).toBeLessThanOrEqual(0);
    expect(layout.formOverflow).toBeLessThanOrEqual(0);
    expect(layout.inputInsideForm).toBe(true);

    const warning = page.locator(".webdav-config .connection-status.warning").first();
    await expect(warning).toBeVisible();
    await expect(warning).toContainText("plain HTTP");
    await capture("task-19-01-options-http-warning.png", warning);

    await page.fill("#webdav-username", WEBDAV_USERNAME);
    await page.fill("#webdav-password", WEBDAV_PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();

    await page.waitForSelector(".webdav-config.signed-in", { timeout: 30000 });
    await expect(page.locator(".webdav-config.signed-in .signed-in-info")).toContainText(
      webdavServerUrl
    );
    await capture("task-19-02-options-signed-in.png", page.locator(".webdav-config.signed-in"));

    const state = await waitFor(
      async () => (await readCloudState()).webdav,
      webdav => webdav?.hasCompletedInitialSync === true,
      { label: "initial WebDAV sync" }
    );
    expect(state.identity).toContain(`127.0.0.1:${server.port}/dav/sessions|${WEBDAV_USERNAME}`);

    const initialList = davRequests().filter(
      entry => entry.method === "PROPFIND" && entry.authorized === true
    );
    expect(initialList.length).toBeGreaterThan(0);
    expect(initialList.every(entry => entry.status === 207)).toBe(true);

    // Browser-side HTTP probe: drive a fresh sync through the service worker,
    // then assert the mock-server JSONL recorded a successful plain-HTTP
    // PROPFIND and Chrome logged no mixed-content/CORS error.
    const probe = await syncCloud();
    expect(probe?.status).toBe("complete");
    const http = assertHttpTransport();
    expect([200, 207]).toContain(http.status);
  });

  test("schedules auto sync through browser.alarms and clears it", async () => {
    await setCheckbox("enabledAutoSync", true);

    const alarm = await waitFor(
      async () => {
        await send({ message: "syncCloudAuto" });
        return page.evaluate(() => chrome.alarms.get("autoSync"));
      },
      value => Boolean(value),
      { label: "autoSync alarm", timeout: 10000 }
    );
    expect(alarm.name).toBe("autoSync");
    expect(typeof alarm.scheduledTime).toBe("number");

    await setCheckbox("enabledAutoSync", false);
    const cleared = await waitFor(
      async () => {
        await send({ message: "syncCloudAuto" });
        return page.evaluate(() => chrome.alarms.get("autoSync"));
      },
      value => !value,
      { label: "autoSync alarm clear", timeout: 10000 }
    );
    expect(cleared).toBeFalsy();
  });

  test("uploads a saved session and records it in the mock JSONL log", async () => {
    const session = makeSession(SESSION_IDS.upload, "Upload session", Date.now());
    const saved = await send({ message: "save", session });
    expect(saved.id).toBe(SESSION_IDS.upload);

    const localIds = (
      await waitFor(localSessions, sessions =>
        sessions.some(item => item.id === SESSION_IDS.upload)
      )
    ).map(item => item.id);
    expect(localIds).toContain(SESSION_IDS.upload);

    const result = await syncCloud();
    expect(result?.status).toBe("complete");
    expect(result.uploaded).toBeGreaterThanOrEqual(1);

    const uploadPath = `/dav/sessions/${SESSION_IDS.upload}.json`;
    const put = davRequests().find(entry => entry.method === "PUT" && entry.path === uploadPath);
    expect(put).toBeTruthy();
    expect([201, 204]).toContain(put.status);

    const loggedPut = requestLogLines().find(
      entry => entry.method === "PUT" && entry.path === uploadPath
    );
    expect(loggedPut).toBeTruthy();
    expect(loggedPut.status).toBe(put.status);
    expect(server.state.files.has(uploadPath)).toBe(true);

    await capture("task-19-03-session-uploaded.png", page.locator(".cloud-sync-button"));
  });

  test("deletes the remote file when a synced session is removed locally", async () => {
    const session = makeSession(SESSION_IDS.remoteDelete, "Delete session", Date.now() + 1000);
    await send({ message: "save", session });
    const upload = await syncCloud();
    expect(upload?.status).toBe("complete");
    expect(upload.uploaded).toBe(1);

    const remotePath = `/dav/sessions/${SESSION_IDS.remoteDelete}.json`;
    expect(server.state.files.has(remotePath)).toBe(true);

    await send({ message: "remove", id: SESSION_IDS.remoteDelete });
    expect((await localSessions()).map(item => item.id)).not.toContain(SESSION_IDS.remoteDelete);

    const result = await syncCloud();
    expect(result?.status).toBe("complete");
    expect(result.deletedRemote).toBe(1);

    const deletion = davRequests().find(
      entry => entry.method === "DELETE" && entry.path === remotePath
    );
    expect(deletion).toBeTruthy();
    expect(deletion.status).toBe(204);
    expect(server.state.files.has(remotePath)).toBe(false);
  });

  test("downloads a session added on the server", async () => {
    const session = makeSession(SESSION_IDS.download, "Remote session", Date.now() + 5000);
    const remotePath = seedRemoteSession(session);

    const result = await syncCloud();
    expect(result?.status).toBe("complete");
    expect(result.downloaded).toBe(1);

    const localIds = (await localSessions()).map(item => item.id);
    expect(localIds).toContain(SESSION_IDS.download);

    const get = davRequests().find(
      entry => entry.method === "GET" && entry.path === remotePath && entry.status === 200
    );
    expect(get).toBeTruthy();

    await capture("task-19-04-remote-download.png", page.locator(".cloud-sync-button"));
  });

  test("retains a remote-deleted session with the toggle off and deletes it with the toggle on", async () => {
    const remotePath = `/dav/sessions/${SESSION_IDS.download}.json`;
    const deleteCountBefore = davRequests().filter(entry => entry.method === "DELETE").length;

    server.state.files.delete(remotePath);

    const offResult = await syncCloud();
    expect(offResult?.status).toBe("complete");
    expect(offResult.deletedLocal).toBe(0);
    expect((await localSessions()).map(item => item.id)).toContain(SESSION_IDS.download);
    expect(davRequests().filter(entry => entry.method === "DELETE").length).toBe(deleteCountBefore);
    await capture("task-19-05-remote-deletion-retained.png", page.locator(".cloud-sync-button"));

    await page.evaluate(() => {
      const checkbox = document.getElementById("syncRemoteDeletions");
      if (checkbox) checkbox.click();
    });
    await waitFor(async () => (await readSettings()).syncRemoteDeletions === true, Boolean, {
      label: "syncRemoteDeletions enabled",
      timeout: 10000
    });

    let deleteResult = null;
    const deleted = await waitFor(
      async () => {
        deleteResult = await syncCloud();
        const ids = (await localSessions()).map(item => item.id);
        return !ids.includes(SESSION_IDS.download);
      },
      Boolean,
      { label: "local deletion after remote removal", timeout: 30000 }
    );
    expect(deleted).toBe(true);
    expect(deleteResult?.status).toBe("complete");
    expect(deleteResult.deletedLocal).toBeGreaterThanOrEqual(1);
    await capture("task-19-06-remote-deletion-applied.png", page.locator(".cloud-sync-button"));
  });

  test("does not delete for empty, suspicious, or malformed remote lists", async () => {
    // The guard expectations below describe the default (toggle off) behavior.
    // Earlier tests turned the toggle on, so reset it before checking them.
    await setCheckbox("syncRemoteDeletions", false);

    const guardSessions = GUARD_SESSION_IDS.map((id, index) =>
      makeSession(id, `Guard session ${index + 1}`, Date.now() + 1000 + index)
    );
    for (const session of guardSessions) await send({ message: "save", session });

    const uploadResult = await syncCloud();
    expect(uploadResult?.status).toBe("complete");
    expect(uploadResult.uploaded).toBe(4);

    const baselineIds = (await localSessions()).map(item => item.id).sort();
    expect(baselineIds).toHaveLength(5);
    const deleteCountBefore = davRequests().filter(entry => entry.method === "DELETE").length;

    server.state.mode = "empty";
    const emptyResult = await syncCloud();
    expect(emptyResult?.status).toBe("suspicious");
    expect(emptyResult.complete).not.toBe(true);
    expect((await localSessions()).map(item => item.id).sort()).toEqual(baselineIds);
    await capture("task-19-07-empty-list-guard.png", page.locator(".cloud-sync-button"));

    server.state.mode = "suspicious";
    const suspiciousResult = await syncCloud();
    expect(suspiciousResult?.status).toBe("suspicious");
    expect((await localSessions()).map(item => item.id).sort()).toEqual(baselineIds);
    await capture("task-19-08-suspicious-list-guard.png", page.locator(".cloud-sync-button"));

    server.state.mode = "malformed";
    const malformedResult = await syncCloud();
    expect(malformedResult?.status).toBe("listError");
    expect((await localSessions()).map(item => item.id).sort()).toEqual(baselineIds);

    server.state.mode = "normal";
    expect(davRequests().filter(entry => entry.method === "DELETE").length).toBe(deleteCountBefore);
  });

  test("deletes local sessions when an opted-in sync sees the cloud emptied", async () => {
    await setCheckbox("syncRemoteDeletions", true);

    const deletedIds = [
      "77777777-7777-4777-8777-777777777777",
      "88888888-8888-4888-8888-888888888888"
    ];
    const sessions = deletedIds.map((id, index) =>
      makeSession(id, `Opt-in session ${index + 1}`, Date.now() + 40000 + index)
    );
    for (const session of sessions) await send({ message: "save", session });

    const upload = await syncCloud();
    expect(upload?.status).toBe("complete");
    expect(upload.uploaded).toBe(2);
    for (const id of deletedIds) {
      expect(server.state.files.has(`/dav/sessions/${id}.json`)).toBe(true);
    }

    // Simulate the user deleting every file directly on the WebDAV server. The
    // provider still answers with a structurally complete listing, so with the
    // toggle on the empty list is authoritative and local copies must go.
    server.state.files.clear();

    const result = await syncCloud();
    expect(result?.status).toBe("complete");
    expect(result.deletedLocal).toBeGreaterThanOrEqual(2);

    const remainingIds = (await localSessions()).map(item => item.id);
    for (const id of deletedIds) expect(remainingIds).not.toContain(id);
  });

  test("keeps provider state isolated across a provider switch", async () => {
    const webdavBefore = (await readCloudState()).webdav;
    expect(webdavBefore).toBeTruthy();
    const syncedCountBefore = Object.keys(webdavBefore.syncedFiles).length;

    await selectProvider("google_drive");
    await page.waitForSelector(".google-drive-section");

    const googleResult = await waitFor(
      async () => syncCloud(),
      value => !value,
      { label: "Google sign-in required status", timeout: 15000 }
    );
    expect(googleResult).toBeFalsy();

    const afterSwitch = await readCloudState();
    // The one-time legacy migration intentionally seeds the inactive provider
    // with a default state object, so its presence is allowed. It must be inert:
    // no identity, ledger, queue, or completed-sync flag leaked into it.
    const inactive = afterSwitch.google_drive || {};
    expect(inactive.identity ?? null).toBeNull();
    expect(inactive.syncedFiles ?? {}).toEqual({});
    expect(inactive.removedQueue ?? []).toEqual([]);
    expect(inactive.hasCompletedInitialSync ?? false).toBe(false);
    // The active provider must be untouched by the switch.
    expect(afterSwitch.webdav.identity).toBe(webdavBefore.identity);
    expect(afterSwitch.webdav.syncedFiles).toEqual(webdavBefore.syncedFiles);
    expect(afterSwitch.webdav.removedQueue).toEqual(webdavBefore.removedQueue);
    expect(Object.keys(afterSwitch.webdav.syncedFiles).length).toBe(syncedCountBefore);
    await capture("task-19-09-provider-switch.png", page.locator(".cloud-sync-button"));

    await selectProvider("webdav");
    await page.waitForSelector(".webdav-config.signed-in");

    const backResult = await waitFor(
      async () => syncCloud(),
      value => value?.status === "complete",
      { label: "sync after switching back to WebDAV", timeout: 15000 }
    );
    expect(backResult.uploaded).toBe(0);
    expect((await readCloudState()).webdav.identity).toBe(webdavBefore.identity);
  });

  test("releases the sync lock after an upload failure and succeeds on retry", async () => {
    const session = makeSession(SESSION_IDS.uploadFailure, "Failure session", Date.now() + 20000);
    await send({ message: "save", session });

    server.state.statusOverrides.PUT = 500;
    let rejected = null;
    try {
      await syncCloud();
    } catch (error) {
      rejected = error;
    }
    expect(rejected).toBeTruthy();
    expect(String(rejected.message)).toMatch(/server_error/);

    server.state.statusOverrides.PUT = 0;
    const retried = await syncCloud();
    expect(retried?.status).toBe("complete");
    expect(retried.uploaded).toBe(1);

    const uploadPath = `/dav/sessions/${SESSION_IDS.uploadFailure}.json`;
    expect(server.state.files.has(uploadPath)).toBe(true);
    const putStatuses = davRequests()
      .filter(entry => entry.method === "PUT" && entry.path === uploadPath)
      .map(entry => entry.status);
    expect(putStatuses).toEqual([500, 201]);

    await capture("task-19-10-upload-failure-recovery.png", page.locator(".cloud-sync-button"));
  });

  test("uses the offscreen parser after an export call", async () => {
    await page.evaluate(() => {
      window.__tsmOffscreen = { created: 0, parsed: 0 };
      if (!window.__tsmOffscreenListening) {
        window.__tsmOffscreenListening = true;
        chrome.runtime.onMessage.addListener(message => {
          if (!message) return;
          if (message.message === "offscreen_createObjectUrl") window.__tsmOffscreen.created += 1;
          if (message.message === "offscreen_parseXML") window.__tsmOffscreen.parsed += 1;
        });
      }
    });

    const exportResult = await send({ message: "exportSessions" });
    expect(exportResult).toBeFalsy();

    await waitFor(
      async () => page.evaluate(() => window.__tsmOffscreen.created),
      created => created >= 1,
      { label: "export object URL through offscreen", timeout: 20000 }
    );

    const contexts = await page.evaluate(() =>
      chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })
    );
    expect(contexts).toHaveLength(1);

    const parsedBefore = await page.evaluate(() => window.__tsmOffscreen.parsed);
    // Keep the export-created document alive so this sync proves the parser
    // reuses it. The offscreen listener may win the reply race, so ignore the
    // message result and assert on the observed parse messages instead.
    await sendPreservingOffscreen({ message: "syncCloud" });

    const parsedAfter = await waitFor(
      async () => page.evaluate(() => window.__tsmOffscreen.parsed),
      parsed => parsed > parsedBefore,
      { label: "offscreen XML parser", timeout: 20000 }
    );
    expect(parsedAfter).toBeGreaterThan(parsedBefore);

    await capture("task-19-11-offscreen-parser.png", page.locator(".cloud-sync-button"));
  });

  test("logs no unhandled page errors", async () => {
    expect(consoleErrors).toEqual([]);
  });
});
