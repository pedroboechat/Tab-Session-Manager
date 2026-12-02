import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_PROVIDER_STATE,
  ensureProviderIdentity,
  getProviderState,
  migrateLegacyState,
  normalizeIdentityUrl,
  withProviderState
} from "../../src/common/cloudSyncStateModel.js";
import {
  AUTO_SAVE_SYNC_SETTING_IDS,
  LEGACY_AUTO_SAVE_SYNC_SETTING_ID,
  migrateSettingsObject
} from "../../src/common/settingsMigration.js";
import { createGoogleAuth } from "../../src/common/googleAuth.js";
import { getActiveProviderSyncState, getNeedsSync } from "../../src/common/needsSync.js";

const GOOGLE = "google_drive";
const WEBDAV = "webdav";
const WEBDAV_URL = "https://dav.example.com/remote.php/dav";
const WEBDAV_IDENTITY = `${WEBDAV_URL}|alice`;
const LEGACY_QUEUE = ["pending-a", "pending-b"];
const LEGACY_SYNC_TIME = 1_700_000_000_000;

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

const makeProviderState = (overrides = {}) => ({
  identity: null,
  lastSuccessfulListAt: 0,
  syncedFiles: {},
  removedQueue: [],
  hasCompletedInitialSync: false,
  ...overrides
});

const legacyInstall = (overrides = {}) => ({
  lastSyncTime: LEGACY_SYNC_TIME,
  removedQueue: [...LEGACY_QUEUE],
  [LEGACY_AUTO_SAVE_SYNC_SETTING_ID]: false,
  cloudProvider: GOOGLE,
  signedInEmail: "legacy@example.com",
  webdavSignedIn: false,
  webdavServerUrl: "",
  webdavUsername: "",
  syncUserSavedSessions: true,
  syncRegularSessions: true,
  syncWinCloseSessions: true,
  syncBrowserExitSessions: true,
  ...overrides
});

/**
 * Simulate the one-time pure migration pass performed for a legacy install:
 * the legacy `includesAutoSaveToSync` flag migrates independently from the
 * legacy global sync timestamp/queue, which seed a single provider.
 */
const migrateInstall = settings => ({
  settings: migrateSettingsObject(settings),
  cloudSyncState: migrateLegacyState({
    legacyLastSyncTime: settings.lastSyncTime,
    legacyRemovedQueue: settings.removedQueue,
    cloudProvider: settings.cloudProvider,
    signedInEmail: settings.signedInEmail,
    webdavSignedIn: settings.webdavSignedIn,
    webdavServerUrl: settings.webdavServerUrl,
    webdavUsername: settings.webdavUsername
  })
});

// ---------------------------------------------------------------------------
// Legacy install migration
// ---------------------------------------------------------------------------

test("legacy Google install migrates once into google_drive with pending deletions intact", () => {
  const legacy = legacyInstall();
  const { settings, cloudSyncState } = migrateInstall(legacy);

  assert.equal(hasOwn(settings, LEGACY_AUTO_SAVE_SYNC_SETTING_ID), false);
  for (const settingId of AUTO_SAVE_SYNC_SETTING_IDS) {
    assert.equal(settings[settingId], false);
  }
  assert.equal(settings.syncUserSavedSessions, true);

  assert.deepEqual(cloudSyncState[GOOGLE], {
    identity: "legacy@example.com",
    lastSuccessfulListAt: LEGACY_SYNC_TIME,
    syncedFiles: {},
    removedQueue: LEGACY_QUEUE,
    hasCompletedInitialSync: true
  });
  assert.deepEqual(cloudSyncState[WEBDAV], DEFAULT_PROVIDER_STATE);

  // Re-running the migration over the same legacy snapshot is a no-op, and the
  // seeded identity keeps the migrated queue through the first sign-in.
  const secondPass = migrateInstall(legacy);
  assert.deepEqual(secondPass.settings, settings);
  assert.deepEqual(secondPass.cloudSyncState, cloudSyncState);
  assert.deepEqual(
    ensureProviderIdentity(cloudSyncState, GOOGLE, "legacy@example.com"),
    cloudSyncState
  );
});

test("legacy WebDAV install migrates into webdav only and retains state on re-sign-in", () => {
  const legacy = legacyInstall({
    cloudProvider: WEBDAV,
    signedInEmail: "ignored@example.com",
    webdavSignedIn: true,
    webdavServerUrl: "https://DAV.Example.com/remote.php/dav/",
    webdavUsername: "alice"
  });
  const { cloudSyncState } = migrateInstall(legacy);

  assert.deepEqual(cloudSyncState[GOOGLE], DEFAULT_PROVIDER_STATE);
  assert.deepEqual(cloudSyncState[WEBDAV], {
    identity: WEBDAV_IDENTITY,
    lastSuccessfulListAt: LEGACY_SYNC_TIME,
    syncedFiles: {},
    removedQueue: LEGACY_QUEUE,
    hasCompletedInitialSync: true
  });

  const signInIdentity = `${normalizeIdentityUrl(legacy.webdavServerUrl)}|${legacy.webdavUsername}`;
  assert.equal(signInIdentity, WEBDAV_IDENTITY);
  assert.deepEqual(ensureProviderIdentity(cloudSyncState, WEBDAV, signInIdentity), cloudSyncState);

  // The same server expressed without the trailing slash must retain as well.
  assert.deepEqual(
    ensureProviderIdentity(cloudSyncState, WEBDAV, `${WEBDAV_URL}|alice`)[WEBDAV],
    cloudSyncState[WEBDAV]
  );
});

test("legacy state falls back to Google when WebDAV was selected but never signed in", () => {
  const { cloudSyncState } = migrateInstall(
    legacyInstall({
      cloudProvider: WEBDAV,
      webdavSignedIn: false,
      webdavServerUrl: WEBDAV_URL,
      webdavUsername: "alice"
    })
  );

  assert.equal(cloudSyncState[GOOGLE].identity, "legacy@example.com");
  assert.deepEqual(cloudSyncState[GOOGLE].removedQueue, LEGACY_QUEUE);
  assert.deepEqual(cloudSyncState[WEBDAV], DEFAULT_PROVIDER_STATE);
});

test("changed Google email resets only the Google provider", () => {
  const migrated = migrateInstall(legacyInstall()).cloudSyncState;
  const webdavBefore = structuredClone(migrated[WEBDAV]);

  const changed = ensureProviderIdentity(migrated, GOOGLE, "changed@example.com");

  assert.deepEqual(changed[GOOGLE], {
    identity: "changed@example.com",
    lastSuccessfulListAt: 0,
    syncedFiles: {},
    removedQueue: [],
    hasCompletedInitialSync: false
  });
  assert.deepEqual(changed[WEBDAV], webdavBefore);
});

test("changed WebDAV URL or username resets only the WebDAV provider", () => {
  const migrated = migrateInstall(
    legacyInstall({
      cloudProvider: WEBDAV,
      webdavSignedIn: true,
      webdavServerUrl: WEBDAV_URL,
      webdavUsername: "alice"
    })
  ).cloudSyncState;
  const googleBefore = structuredClone(migrated[GOOGLE]);

  const changedServer = ensureProviderIdentity(
    migrated,
    WEBDAV,
    "https://other.example.com/dav|alice"
  );
  assert.deepEqual(changedServer[WEBDAV], {
    identity: "https://other.example.com/dav|alice",
    lastSuccessfulListAt: 0,
    syncedFiles: {},
    removedQueue: [],
    hasCompletedInitialSync: false
  });
  assert.deepEqual(changedServer[GOOGLE], googleBefore);

  const changedUsername = ensureProviderIdentity(migrated, WEBDAV, `${WEBDAV_URL}|bob`);
  assert.equal(changedUsername[WEBDAV].identity, `${WEBDAV_URL}|bob`);
  assert.deepEqual(changedUsername[WEBDAV].syncedFiles, {});
  assert.deepEqual(changedUsername[WEBDAV].removedQueue, []);
  assert.deepEqual(changedUsername[GOOGLE], googleBefore);
});

test("migrated pending deletions survive identity retention and drive the sync indicator", () => {
  const { settings, cloudSyncState } = migrateInstall(legacyInstall());
  const activeSettings = {
    ...settings,
    cloudProvider: GOOGLE,
    signedInEmail: "legacy@example.com"
  };

  const retained = ensureProviderIdentity(cloudSyncState, GOOGLE, "legacy@example.com");
  assert.deepEqual(retained[GOOGLE].removedQueue, LEGACY_QUEUE);
  assert.equal(getNeedsSync([], retained[GOOGLE], activeSettings), true);

  const webdavSettings = {
    ...settings,
    cloudProvider: WEBDAV,
    signedInEmail: "",
    webdavSignedIn: true,
    webdavServerUrl: WEBDAV_URL
  };
  // Google's pending queue must not leak into the WebDAV provider.
  assert.equal(getNeedsSync([], retained[WEBDAV], webdavSettings), false);
});

// ---------------------------------------------------------------------------
// Google provider-state reconciliation (T10 fetch/auth stubs, no live network)
// ---------------------------------------------------------------------------

const jsonResponse = (body, { status = 200 } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body
});

const authState = () => ({
  [GOOGLE]: makeProviderState({
    identity: "legacy@example.com",
    lastSuccessfulListAt: 1000,
    syncedFiles: { "session-1": 200 },
    removedQueue: ["pending-google"],
    hasCompletedInitialSync: true
  }),
  [WEBDAV]: makeProviderState({
    identity: WEBDAV_IDENTITY,
    lastSuccessfulListAt: 2000,
    syncedFiles: { "session-2": 300 },
    removedQueue: ["pending-webdav"],
    hasCompletedInitialSync: true
  })
});

const createGoogleAuthHarness = ({
  state = authState(),
  settings = {},
  tokenHandler = async () =>
    jsonResponse({ access_token: "access", refresh_token: "refresh", expires_in: 3600 }),
  userinfoHandler = async () => jsonResponse({ email: "legacy@example.com" })
} = {}) => {
  let currentSettings = {
    signedInEmail: "legacy@example.com",
    accessToken: "old-access",
    refreshToken: "old-refresh",
    tokenExpiration: 0,
    ...settings
  };
  let currentState = structuredClone(state);
  const saveCalls = [];

  const auth = createGoogleAuth({
    fetchImpl: async (url, init) => {
      if (url.includes("/oauth2/v1/userinfo")) return userinfoHandler();
      if (url.includes("/oauth2/v4/token")) return tokenHandler(JSON.parse(init.body));
      if (url.includes("/revoke")) return jsonResponse({});
      throw new Error(`Unexpected Google URL in test stub: ${url}`);
    },
    getAuthCode: async () => "auth-code",
    getSettings: key => currentSettings[key],
    setSettings: async (key, value) => {
      currentSettings = { ...currentSettings, [key]: value };
    },
    loadState: async () => structuredClone(currentState),
    saveState: async nextState => {
      const copy = structuredClone(nextState);
      saveCalls.push(copy);
      currentState = copy;
    },
    getRedirectURL: () => "https://redirect.example/oauth",
    clientId: "client-id",
    clientSecret: "client-secret",
    now: () => 1000
  });

  return {
    auth,
    getSettings: key => currentSettings[key],
    getState: () => structuredClone(currentState),
    saveCalls
  };
};

test("Google sign-in with the same email retains Google state and pending deletions", async () => {
  const fixture = createGoogleAuthHarness();
  const before = fixture.getState();

  assert.equal(await fixture.auth.signIn(), true);

  assert.deepEqual(fixture.getState(), before);
  assert.equal(fixture.getSettings("signedInEmail"), "legacy@example.com");
  assert.equal(fixture.getSettings("accessToken"), "access");
  assert.equal(fixture.getSettings("tokenExpiration"), 1000 + 3600 * 1000);
});

test("Google sign-in with a changed email resets only Google state", async () => {
  const fixture = createGoogleAuthHarness({
    userinfoHandler: async () => jsonResponse({ email: "changed@example.com" })
  });
  const webdavBefore = structuredClone(fixture.getState()[WEBDAV]);

  assert.equal(await fixture.auth.signIn(), true);
  const after = fixture.getState();

  assert.deepEqual(after[GOOGLE], {
    identity: "changed@example.com",
    lastSuccessfulListAt: 0,
    syncedFiles: {},
    removedQueue: [],
    hasCompletedInitialSync: false
  });
  assert.deepEqual(after[WEBDAV], webdavBefore);
});

test("Google sign-out retains both provider ledgers and the Google identity", async () => {
  const fixture = createGoogleAuthHarness();
  const before = fixture.getState();

  assert.equal(await fixture.auth.signOut(), true);

  assert.deepEqual(fixture.getState(), before);
  assert.equal(fixture.getSettings("signedInEmail"), "");
  assert.equal(fixture.getSettings("accessToken"), "");
  assert.equal(fixture.getSettings("refreshToken"), "");
});

const refreshExpiresThenInteractiveSucceeds = () => async params => {
  if (params.grant_type === "refresh_token") {
    return jsonResponse({ error: "invalid_grant" }, { status: 401 });
  }
  return jsonResponse({
    access_token: "interactive-access",
    refresh_token: "interactive-refresh",
    expires_in: 3600
  });
};

test("Google silent refresh with a changed email resets only Google state", async () => {
  const fixture = createGoogleAuthHarness({
    settings: { tokenExpiration: 0 },
    tokenHandler: refreshExpiresThenInteractiveSucceeds(),
    userinfoHandler: async () => jsonResponse({ email: "silent-change@example.com" })
  });
  const webdavBefore = structuredClone(fixture.getState()[WEBDAV]);

  assert.equal(await fixture.auth.refreshAccessToken(true), "interactive-access");
  const after = fixture.getState();

  assert.equal(after[GOOGLE].identity, "silent-change@example.com");
  assert.equal(after[GOOGLE].lastSuccessfulListAt, 0);
  assert.deepEqual(after[GOOGLE].syncedFiles, {});
  assert.deepEqual(after[GOOGLE].removedQueue, []);
  assert.equal(after[GOOGLE].hasCompletedInitialSync, false);
  assert.deepEqual(after[WEBDAV], webdavBefore);
});

// ---------------------------------------------------------------------------
// getNeedsSync with provider-scoped state and granular flags
// ---------------------------------------------------------------------------

const googleSettings = (overrides = {}) => ({
  cloudProvider: GOOGLE,
  signedInEmail: "legacy@example.com",
  webdavSignedIn: false,
  webdavServerUrl: "",
  ...overrides
});

const webdavSettings = (overrides = {}) => ({
  cloudProvider: WEBDAV,
  signedInEmail: "",
  webdavSignedIn: true,
  webdavServerUrl: WEBDAV_URL,
  ...overrides
});

const makeSession = (id, lastEditedTime, tag = []) => ({ id, lastEditedTime, tag });

test("getNeedsSync uses only the active provider's ledger", () => {
  const allState = {
    [GOOGLE]: makeProviderState({ syncedFiles: { a: 100 }, hasCompletedInitialSync: true }),
    [WEBDAV]: makeProviderState({ syncedFiles: {}, hasCompletedInitialSync: true })
  };
  const session = makeSession("a", 100);

  assert.equal(
    getNeedsSync([session], getProviderState(allState, GOOGLE), googleSettings()),
    false
  );
  assert.equal(getNeedsSync([session], getProviderState(allState, WEBDAV), webdavSettings()), true);

  assert.deepEqual(
    getActiveProviderSyncState({ ...googleSettings(), cloudSyncState: allState }).syncedFiles,
    { a: 100 }
  );
  assert.deepEqual(
    getActiveProviderSyncState({ ...webdavSettings(), cloudSyncState: allState }).syncedFiles,
    {}
  );
});

test("pending deletions are provider-scoped", () => {
  const googlePending = {
    [GOOGLE]: makeProviderState({ removedQueue: ["google-only"] }),
    [WEBDAV]: makeProviderState({ removedQueue: [] })
  };
  assert.equal(getNeedsSync([], getProviderState(googlePending, GOOGLE), googleSettings()), true);
  assert.equal(getNeedsSync([], getProviderState(googlePending, WEBDAV), webdavSettings()), false);

  const webdavPending = {
    [GOOGLE]: makeProviderState({ removedQueue: [] }),
    [WEBDAV]: makeProviderState({ removedQueue: ["webdav-only"] })
  };
  assert.equal(getNeedsSync([], getProviderState(webdavPending, GOOGLE), googleSettings()), false);
  assert.equal(getNeedsSync([], getProviderState(webdavPending, WEBDAV), webdavSettings()), true);
});

test("migrated granular flags exclude disabled session types from needs-sync", () => {
  const { settings, cloudSyncState } = migrateInstall(
    legacyInstall({ lastSyncTime: 0, removedQueue: [] })
  );
  const active = { ...settings, cloudProvider: GOOGLE, signedInEmail: "legacy@example.com" };
  const state = cloudSyncState[GOOGLE];

  const regular = makeSession("regular", 1, ["regular"]);
  const winClose = makeSession("winClose", 1, ["winClose"]);
  const browserExit = makeSession("browserExit", 1, ["browserExit"]);
  const userSaved = makeSession("userSaved", 1);

  assert.equal(getNeedsSync([regular, winClose, browserExit], state, active), false);
  assert.equal(getNeedsSync([userSaved], state, active), true);
  assert.equal(
    getNeedsSync([userSaved], state, { ...active, syncUserSavedSessions: false }),
    false
  );

  assert.equal(getNeedsSync([regular], state, { ...active, syncRegularSessions: true }), true);
  assert.equal(getNeedsSync([winClose], state, { ...active, syncWinCloseSessions: true }), true);
  assert.equal(
    getNeedsSync([browserExit], state, { ...active, syncBrowserExitSessions: true }),
    true
  );
});

// ---------------------------------------------------------------------------
// Cross-provider isolation
// ---------------------------------------------------------------------------

test("WebDAV never inherits Google state and Google never inherits WebDAV state", () => {
  const googleOnly = migrateInstall(legacyInstall()).cloudSyncState;
  assert.deepEqual(googleOnly[WEBDAV], DEFAULT_PROVIDER_STATE);

  const webdavOnly = migrateInstall(
    legacyInstall({
      cloudProvider: WEBDAV,
      webdavSignedIn: true,
      webdavServerUrl: WEBDAV_URL,
      webdavUsername: "alice"
    })
  ).cloudSyncState;
  assert.deepEqual(webdavOnly[GOOGLE], DEFAULT_PROVIDER_STATE);

  const both = withProviderState(googleOnly, WEBDAV, {
    lastSuccessfulListAt: 42,
    syncedFiles: { "webdav-session": 1 },
    removedQueue: ["webdav-deleted"],
    hasCompletedInitialSync: true
  });
  assert.deepEqual(both[GOOGLE], googleOnly[GOOGLE]);

  const googleChanged = ensureProviderIdentity(both, GOOGLE, "other@example.com");
  assert.deepEqual(googleChanged[WEBDAV], both[WEBDAV]);

  const webdavChanged = ensureProviderIdentity(both, WEBDAV, "https://elsewhere.example.com|bob");
  assert.deepEqual(webdavChanged[GOOGLE], both[GOOGLE]);
});

// ---------------------------------------------------------------------------
// Legacy key scoped to JS/JSX sources
// ---------------------------------------------------------------------------

const SRC_DIR = fileURLToPath(new URL("../../src/", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

const listJsSourceFiles = async directory => {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await listJsSourceFiles(path)));
    else if (entry.isFile() && (entry.name.endsWith(".js") || entry.name.endsWith(".jsx"))) {
      files.push(path);
    }
  }
  return files;
};

test("legacy auto-save key only remains in the pure settings migration module", async () => {
  const files = await listJsSourceFiles(SRC_DIR);
  assert.ok(files.length > 0);
  assert.ok(files.includes(join(SRC_DIR, "common", "settingsMigration.js")));

  const references = [];
  for (const file of files) {
    const content = await readFile(file, "utf8");
    if (content.includes(LEGACY_AUTO_SAVE_SYNC_SETTING_ID)) {
      references.push(relative(REPO_ROOT, file).replaceAll("\\", "/"));
    }
  }

  // Mirrors the JS/JSX-scoped grep from T22. Locale JSON files may still keep
  // their old message keys; they are intentionally outside this scan.
  assert.deepEqual(references.sort(), ["src/common/settingsMigration.js"]);
});
