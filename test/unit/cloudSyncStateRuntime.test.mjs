import { test } from "node:test";
import assert from "node:assert/strict";

import {
  hasCloudSyncState,
  migrateLegacyCloudSyncState
} from "../../src/common/cloudSyncStateRuntime.js";
import { DEFAULT_PROVIDER_STATE } from "../../src/common/cloudSyncStateModel.js";

const GOOGLE = "google_drive";
const WEBDAV = "webdav";
const LEGACY_SYNC_TIME = 1_700_000_000_000;
const LEGACY_QUEUE = ["pending-a", "pending-b"];

const createStore = (initial = {}) => {
  const data = structuredClone(initial);
  const events = [];
  return {
    data,
    events,
    getSetting: id => data[id],
    setSetting: async (id, value) => {
      events.push(`set:${id}`);
      data[id] = value;
    },
    deleteSettings: async ids => {
      events.push(`delete:${ids.join(",")}`);
      for (const id of ids) delete data[id];
    }
  };
};

const legacyGoogle = () => ({
  lastSyncTime: LEGACY_SYNC_TIME,
  removedQueue: [...LEGACY_QUEUE],
  cloudProvider: GOOGLE,
  signedInEmail: "legacy@example.com",
  webdavSignedIn: false,
  webdavServerUrl: "",
  webdavUsername: ""
});

test("no state plus legacy Google values migrates once and deletes legacy keys last", async () => {
  const store = createStore(legacyGoogle());

  const result = await migrateLegacyCloudSyncState(store);

  assert.equal(result.migrated, true);
  assert.deepEqual(result.state[GOOGLE], {
    identity: "legacy@example.com",
    lastSuccessfulListAt: LEGACY_SYNC_TIME,
    syncedFiles: {},
    removedQueue: LEGACY_QUEUE,
    hasCompletedInitialSync: true
  });
  assert.deepEqual(result.state[WEBDAV], DEFAULT_PROVIDER_STATE);
  assert.deepEqual(store.data.cloudSyncState, result.state);
  assert.equal(store.data.lastSyncTime, undefined);
  assert.equal(store.data.removedQueue, undefined);
  assert.deepEqual(store.events, ["set:cloudSyncState", "delete:lastSyncTime,removedQueue"]);
});

test("legacy WebDAV values migrate into webdav with a normalized identity", async () => {
  const store = createStore({
    lastSyncTime: LEGACY_SYNC_TIME,
    removedQueue: [...LEGACY_QUEUE],
    cloudProvider: WEBDAV,
    signedInEmail: "ignored@example.com",
    webdavSignedIn: true,
    webdavServerUrl: "https://DAV.Example.com/remote.php/dav/",
    webdavUsername: "alice"
  });

  const { state } = await migrateLegacyCloudSyncState(store);

  assert.deepEqual(state[GOOGLE], DEFAULT_PROVIDER_STATE);
  assert.deepEqual(state[WEBDAV], {
    identity: "https://dav.example.com/remote.php/dav|alice",
    lastSuccessfulListAt: LEGACY_SYNC_TIME,
    syncedFiles: {},
    removedQueue: LEGACY_QUEUE,
    hasCompletedInitialSync: true
  });
});

test("existing per-provider state is untouched and no legacy key is deleted", async () => {
  const existing = {
    [GOOGLE]: {
      identity: "existing@example.com",
      lastSuccessfulListAt: 42,
      syncedFiles: { session: 7 },
      removedQueue: ["existing-pending"],
      hasCompletedInitialSync: true
    }
  };
  const store = createStore({
    ...legacyGoogle(),
    cloudSyncState: structuredClone(existing)
  });

  const result = await migrateLegacyCloudSyncState(store);

  assert.equal(result.migrated, false);
  assert.deepEqual(store.data.cloudSyncState, existing);
  assert.equal(store.data.lastSyncTime, LEGACY_SYNC_TIME);
  assert.deepEqual(store.data.removedQueue, LEGACY_QUEUE);
  assert.deepEqual(store.events, []);
});

test("a second call is a no-op", async () => {
  const store = createStore(legacyGoogle());

  const first = await migrateLegacyCloudSyncState(store);
  const eventsAfterFirst = [...store.events];
  const second = await migrateLegacyCloudSyncState(store);

  assert.equal(first.migrated, true);
  assert.equal(second.migrated, false);
  assert.deepEqual(second.state, first.state);
  assert.deepEqual(store.events, eventsAfterFirst);
});

test("missing or invalid legacy values fall back to safe defaults", async () => {
  const store = createStore({
    lastSyncTime: "not-a-number",
    removedQueue: "not-an-array"
  });

  const { migrated, state } = await migrateLegacyCloudSyncState(store);

  assert.equal(migrated, true);
  assert.deepEqual(state[GOOGLE], {
    identity: null,
    lastSuccessfulListAt: 0,
    syncedFiles: {},
    removedQueue: [],
    hasCompletedInitialSync: false
  });
  assert.deepEqual(state[WEBDAV], DEFAULT_PROVIDER_STATE);
});

test("hasCloudSyncState treats only non-empty objects as existing state", () => {
  assert.equal(hasCloudSyncState({}), false);
  assert.equal(hasCloudSyncState(null), false);
  assert.equal(hasCloudSyncState([]), false);
  assert.equal(hasCloudSyncState("x"), false);
  assert.equal(hasCloudSyncState({ [GOOGLE]: {} }), true);
});
