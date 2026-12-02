import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_PROVIDER_STATE,
  getProviderState,
  withProviderState,
  ensureProviderIdentity,
  normalizeIdentityUrl,
  migrateLegacyState,
  markSynced,
  unmarkSynced,
  pruneSynced,
  mergeProviderStateWrite
} from "../../src/common/cloudSyncStateModel.js";

const makeState = (overrides = {}) => ({
  identity: "identity",
  lastSuccessfulListAt: 10,
  syncedFiles: { a: 1 },
  removedQueue: ["q"],
  hasCompletedInitialSync: true,
  ...overrides
});

const makeAllState = (overrides = {}) => ({
  google_drive: makeState({ identity: "google@example.com" }),
  webdav: makeState({ identity: "https://dav.example.com|alice" }),
  ...overrides
});

// ---------------------------------------------------------------------------
// DEFAULT_PROVIDER_STATE / getProviderState
// ---------------------------------------------------------------------------

test("DEFAULT_PROVIDER_STATE has the documented shape and is frozen", () => {
  assert.deepEqual(DEFAULT_PROVIDER_STATE, {
    identity: null,
    lastSuccessfulListAt: 0,
    syncedFiles: {},
    removedQueue: [],
    hasCompletedInitialSync: false
  });
  assert.equal(Object.isFrozen(DEFAULT_PROVIDER_STATE), true);
  assert.equal(Object.isFrozen(DEFAULT_PROVIDER_STATE.syncedFiles), true);
  assert.equal(Object.isFrozen(DEFAULT_PROVIDER_STATE.removedQueue), true);
});

test("getProviderState returns defaults for a missing provider without sharing them", () => {
  const first = getProviderState({}, "google_drive");
  const second = getProviderState({}, "google_drive");

  assert.deepEqual(first, DEFAULT_PROVIDER_STATE);
  assert.notEqual(first.syncedFiles, DEFAULT_PROVIDER_STATE.syncedFiles);
  assert.notEqual(first.removedQueue, DEFAULT_PROVIDER_STATE.removedQueue);
  assert.notEqual(first.syncedFiles, second.syncedFiles);

  first.syncedFiles.s1 = 1;
  first.removedQueue.push("s1");
  assert.deepEqual(DEFAULT_PROVIDER_STATE.syncedFiles, {});
  assert.deepEqual(DEFAULT_PROVIDER_STATE.removedQueue, []);
  assert.deepEqual(second.syncedFiles, {});
  assert.deepEqual(second.removedQueue, []);
});

test("getProviderState returns a deep copy of the stored provider state", () => {
  const allState = makeAllState();
  const state = getProviderState(allState, "google_drive");

  assert.deepEqual(state, allState.google_drive);
  state.syncedFiles.a = 999;
  state.removedQueue.push("mutated");
  assert.equal(allState.google_drive.syncedFiles.a, 1);
  assert.deepEqual(allState.google_drive.removedQueue, ["q"]);
});

test("getProviderState returns defaults for an unknown provider", () => {
  assert.deepEqual(getProviderState(makeAllState(), "unknown"), DEFAULT_PROVIDER_STATE);
});

// ---------------------------------------------------------------------------
// withProviderState
// ---------------------------------------------------------------------------

test("withProviderState updates only the target provider", () => {
  const allState = makeAllState();
  const next = withProviderState(allState, "webdav", { lastSuccessfulListAt: 42 });

  assert.equal(next.webdav.lastSuccessfulListAt, 42);
  assert.deepEqual(next.google_drive, allState.google_drive);
  assert.equal(allState.webdav.lastSuccessfulListAt, 10);
});

test("withProviderState does not share replaced arrays or objects", () => {
  const allState = makeAllState();
  const next = withProviderState(allState, "google_drive", {
    syncedFiles: { s1: 5 },
    removedQueue: ["r1"]
  });

  next.google_drive.syncedFiles.s1 = 99;
  next.google_drive.removedQueue.push("r2");
  assert.deepEqual(next.google_drive.syncedFiles, { s1: 99 });
  assert.deepEqual(next.google_drive.removedQueue, ["r1", "r2"]);
  // The original state was never mutated.
  assert.deepEqual(allState.google_drive.syncedFiles, { a: 1 });
  assert.deepEqual(allState.google_drive.removedQueue, ["q"]);
});

test("withProviderState merges fields not present in the patch", () => {
  const allState = makeAllState();
  const next = withProviderState(allState, "google_drive", { identity: "next@example.com" });

  assert.equal(next.google_drive.identity, "next@example.com");
  assert.equal(next.google_drive.lastSuccessfulListAt, 10);
  assert.deepEqual(next.google_drive.syncedFiles, { a: 1 });
  assert.deepEqual(next.google_drive.removedQueue, ["q"]);
  assert.equal(next.google_drive.hasCompletedInitialSync, true);
});

// ---------------------------------------------------------------------------
// ensureProviderIdentity
// ---------------------------------------------------------------------------

test("ensureProviderIdentity retains state when the identity is unchanged", () => {
  const allState = makeAllState();
  const next = ensureProviderIdentity(allState, "google_drive", "google@example.com");

  assert.deepEqual(next.google_drive, allState.google_drive);
  assert.deepEqual(next.webdav, allState.webdav);
});

test("ensureProviderIdentity resets only the changed provider", () => {
  const allState = makeAllState();
  const next = ensureProviderIdentity(allState, "google_drive", "new@example.com");

  assert.deepEqual(next.google_drive, {
    identity: "new@example.com",
    lastSuccessfulListAt: 0,
    syncedFiles: {},
    removedQueue: [],
    hasCompletedInitialSync: false
  });
  assert.deepEqual(next.webdav, allState.webdav);
});

test("ensureProviderIdentity resets on null -> identity and identity -> null", () => {
  const empty = { ...makeAllState(), google_drive: makeState({ identity: null }) };
  const toIdentity = ensureProviderIdentity(empty, "google_drive", "a@example.com");
  assert.equal(toIdentity.google_drive.identity, "a@example.com");
  assert.deepEqual(toIdentity.google_drive.syncedFiles, {});

  const toNull = ensureProviderIdentity(makeAllState(), "google_drive", null);
  assert.deepEqual(toNull.google_drive, DEFAULT_PROVIDER_STATE);
});

test("ensureProviderIdentity keeps same identity but returns independent copies", () => {
  const allState = makeAllState();
  const next = ensureProviderIdentity(allState, "webdav", "https://dav.example.com|alice");
  next.webdav.syncedFiles.injected = true;
  next.webdav.removedQueue.push("injected");

  assert.equal(allState.webdav.syncedFiles.injected, undefined);
  assert.deepEqual(allState.webdav.removedQueue, ["q"]);
});

// ---------------------------------------------------------------------------
// normalizeIdentityUrl
// ---------------------------------------------------------------------------

test("normalizeIdentityUrl adds https, lowercases the host, and strips trailing slashes", () => {
  assert.equal(normalizeIdentityUrl("Example.COM/dav/"), "https://example.com/dav");
  assert.equal(normalizeIdentityUrl("https://Example.COM/dav///"), "https://example.com/dav");
  assert.equal(normalizeIdentityUrl("https://example.com/"), "https://example.com");
});

test("normalizeIdentityUrl preserves explicit paths, ports, and protocols", () => {
  assert.equal(
    normalizeIdentityUrl("https://dav.example.com:8443/remote.php/dav/"),
    "https://dav.example.com:8443/remote.php/dav"
  );
  assert.equal(normalizeIdentityUrl("http://dav.example.com/dav"), "http://dav.example.com/dav");
  assert.equal(
    normalizeIdentityUrl("https://dav.example.com:443/dav"),
    "https://dav.example.com/dav"
  );
});

test("normalizeIdentityUrl drops queries and fragments", () => {
  assert.equal(
    normalizeIdentityUrl("https://dav.example.com/dav/?token=x#fragment"),
    "https://dav.example.com/dav"
  );
});

test("normalizeIdentityUrl returns an empty string for empty or non-string input", () => {
  for (const value of ["", "   ", null, undefined, 0, {}, []]) {
    assert.equal(normalizeIdentityUrl(value), "");
  }
});

// ---------------------------------------------------------------------------
// migrateLegacyState
// ---------------------------------------------------------------------------

test("migrates legacy Google state into google_drive and leaves webdav at defaults", () => {
  const result = migrateLegacyState({
    legacyLastSyncTime: 1000,
    legacyRemovedQueue: ["gone"],
    cloudProvider: "google_drive",
    signedInEmail: "user@example.com",
    webdavSignedIn: false,
    webdavServerUrl: "",
    webdavUsername: ""
  });

  assert.deepEqual(result.google_drive, {
    identity: "user@example.com",
    lastSuccessfulListAt: 1000,
    syncedFiles: {},
    removedQueue: ["gone"],
    hasCompletedInitialSync: true
  });
  assert.deepEqual(result.webdav, DEFAULT_PROVIDER_STATE);
});

test("migrates legacy WebDAV state into webdav when signed in to WebDAV", () => {
  const result = migrateLegacyState({
    legacyLastSyncTime: 500,
    legacyRemovedQueue: ["gone"],
    cloudProvider: "webdav",
    signedInEmail: "ignored@example.com",
    webdavSignedIn: true,
    webdavServerUrl: "https://DAV.example.com/remote.php/dav/",
    webdavUsername: "alice"
  });

  assert.equal(result.webdav.identity, "https://dav.example.com/remote.php/dav|alice");
  assert.equal(result.webdav.lastSuccessfulListAt, 500);
  assert.deepEqual(result.webdav.removedQueue, ["gone"]);
  assert.equal(result.webdav.hasCompletedInitialSync, true);
  assert.deepEqual(result.webdav.syncedFiles, {});
  assert.deepEqual(result.google_drive, DEFAULT_PROVIDER_STATE);
});

test("falls back to google_drive when cloudProvider is webdav but WebDAV is not signed in", () => {
  const result = migrateLegacyState({
    legacyLastSyncTime: 0,
    legacyRemovedQueue: [],
    cloudProvider: "webdav",
    signedInEmail: "user@example.com",
    webdavSignedIn: false,
    webdavServerUrl: "https://dav.example.com/",
    webdavUsername: "alice"
  });

  assert.equal(result.google_drive.identity, "user@example.com");
  assert.equal(result.google_drive.hasCompletedInitialSync, false);
  assert.deepEqual(result.webdav, DEFAULT_PROVIDER_STATE);
});

test("migrates to google_drive with a null identity when no account is recorded", () => {
  const result = migrateLegacyState({});
  assert.deepEqual(result.google_drive, DEFAULT_PROVIDER_STATE);
  assert.deepEqual(result.webdav, DEFAULT_PROVIDER_STATE);
});

test("migration derives hasCompletedInitialSync from legacyLastSyncTime > 0", () => {
  const notStarted = migrateLegacyState({ legacyLastSyncTime: 0, signedInEmail: "a@example.com" });
  assert.equal(notStarted.google_drive.hasCompletedInitialSync, false);
  assert.equal(notStarted.google_drive.lastSuccessfulListAt, 0);

  const started = migrateLegacyState({ legacyLastSyncTime: 1, signedInEmail: "a@example.com" });
  assert.equal(started.google_drive.hasCompletedInitialSync, true);
  assert.equal(started.google_drive.lastSuccessfulListAt, 1);
});

test("migration seeds the WebDAV identity so the first post-migration sign-in retains state", () => {
  const result = migrateLegacyState({
    legacyLastSyncTime: 123,
    cloudProvider: "webdav",
    webdavSignedIn: true,
    webdavServerUrl: "https://dav.example.com/",
    webdavUsername: "alice"
  });
  const seeded = result.webdav.identity;

  const signedIn = ensureProviderIdentity(result, "webdav", seeded);
  assert.deepEqual(signedIn.webdav, result.webdav);
  assert.equal(signedIn.webdav.hasCompletedInitialSync, true);
});

test("migration is idempotent (running twice yields the same state)", () => {
  const input = {
    legacyLastSyncTime: 777,
    legacyRemovedQueue: ["x"],
    cloudProvider: "google_drive",
    signedInEmail: "user@example.com",
    webdavSignedIn: false,
    webdavServerUrl: "",
    webdavUsername: ""
  };
  const once = migrateLegacyState(input);
  const twice = migrateLegacyState(input);
  assert.deepEqual(once, twice);
});

test("migration does not share the legacy removed queue array", () => {
  const legacyRemovedQueue = ["a"];
  const result = migrateLegacyState({
    legacyLastSyncTime: 1,
    legacyRemovedQueue,
    signedInEmail: "user@example.com"
  });

  result.google_drive.removedQueue.push("b");
  assert.deepEqual(legacyRemovedQueue, ["a"]);
  assert.deepEqual(result.google_drive.removedQueue, ["a", "b"]);
});

test("migrated providers are isolated (WebDAV does not inherit Google state)", () => {
  const result = migrateLegacyState({
    legacyLastSyncTime: 999,
    legacyRemovedQueue: ["x"],
    cloudProvider: "google_drive",
    signedInEmail: "user@example.com"
  });
  assert.equal(result.google_drive.lastSuccessfulListAt, 999);
  assert.equal(result.webdav.lastSuccessfulListAt, 0);
  assert.equal(result.webdav.identity, null);
  assert.deepEqual(result.webdav.removedQueue, []);
});

// ---------------------------------------------------------------------------
// markSynced / unmarkSynced
// ---------------------------------------------------------------------------

test("markSynced adds a ledger entry without mutating the input", () => {
  const state = makeState();
  const next = markSynced(state, "b", 200);

  assert.deepEqual(next.syncedFiles, { a: 1, b: 200 });
  assert.deepEqual(state.syncedFiles, { a: 1 });
  assert.notEqual(next.syncedFiles, state.syncedFiles);
  assert.notEqual(next.removedQueue, state.removedQueue);
});

test("markSynced ignores an empty or non-string id", () => {
  const state = makeState();
  assert.deepEqual(markSynced(state, "", 5).syncedFiles, { a: 1 });
  assert.deepEqual(markSynced(state, null, 5).syncedFiles, { a: 1 });
});

test("markSynced overwrites an existing ledger timestamp", () => {
  const next = markSynced(makeState(), "a", 500);
  assert.deepEqual(next.syncedFiles, { a: 500 });
});

test("unmarkSynced removes one entry without mutating the input", () => {
  const state = makeState({ syncedFiles: { a: 1, b: 2 } });
  const next = unmarkSynced(state, "b");

  assert.deepEqual(next.syncedFiles, { a: 1 });
  assert.deepEqual(state.syncedFiles, { a: 1, b: 2 });
  assert.notEqual(next.syncedFiles, state.syncedFiles);
});

test("unmarkSynced is a no-op for an unknown id", () => {
  const state = makeState({ syncedFiles: { a: 1 } });
  assert.deepEqual(unmarkSynced(state, "missing").syncedFiles, { a: 1 });
});

// ---------------------------------------------------------------------------
// pruneSynced
// ---------------------------------------------------------------------------

test("pruneSynced keeps ledger ids present locally or in the cloud", () => {
  const state = makeState({ syncedFiles: { a: 1, b: 2, c: 3 } });
  const sessions = [{ id: "a" }];
  const files = [{ id: "some-handle", name: "b" }];
  const next = pruneSynced(state, sessions, files);

  assert.deepEqual(next.syncedFiles, { a: 1, b: 2 });
  assert.deepEqual(state.syncedFiles, { a: 1, b: 2, c: 3 });
  assert.notEqual(next.syncedFiles, state.syncedFiles);
});

test("pruneSynced drops everything when nothing remains anywhere", () => {
  const state = makeState({ syncedFiles: { a: 1, b: 2 } });
  assert.deepEqual(pruneSynced(state, [], []).syncedFiles, {});
});

test("pruneSynced matches cloud files by name, not by provider id", () => {
  const state = makeState({ syncedFiles: { a: 1, b: 2 } });
  const files = [{ id: "b" }]; // provider handle only, no name
  assert.deepEqual(pruneSynced(state, [], files).syncedFiles, {});
});

test("pruneSynced does not mutate the sync queue or identity", () => {
  const state = makeState({ syncedFiles: { a: 1, b: 2 } });
  const next = pruneSynced(state, [{ id: "a" }], []);
  assert.equal(next.identity, state.identity);
  assert.equal(next.lastSuccessfulListAt, state.lastSuccessfulListAt);
  assert.equal(next.hasCompletedInitialSync, state.hasCompletedInitialSync);
  assert.deepEqual(next.removedQueue, state.removedQueue);
  assert.notEqual(next.removedQueue, state.removedQueue);
});

// ---------------------------------------------------------------------------
// Cross-provider isolation through the reducers
// ---------------------------------------------------------------------------

test("marking Google synced does not touch WebDAV state", () => {
  const allState = makeAllState();
  const google = markSynced(getProviderState(allState, "google_drive"), "new", 300);
  const next = withProviderState(allState, "google_drive", google);

  assert.deepEqual(next.google_drive.syncedFiles, { a: 1, new: 300 });
  assert.deepEqual(next.webdav, allState.webdav);
});

// ---------------------------------------------------------------------------
// Concurrent removedQueue merge (sync pass vs. push during sync)
// ---------------------------------------------------------------------------

test("a queue push during a sync survives while other providers stay intact", () => {
  const latest = makeAllState({
    google_drive: makeState({
      identity: "google@example.com",
      syncedFiles: { a: 1 },
      removedQueue: ["queued-during-sync"]
    })
  });
  const patch = {
    identity: "google@example.com",
    lastSuccessfulListAt: 99,
    syncedFiles: { a: 500 },
    removedQueue: [],
    hasCompletedInitialSync: true
  };

  const merged = mergeProviderStateWrite(latest, "google_drive", patch, {
    baselineQueue: [],
    deletedQueueIds: []
  });

  assert.deepEqual(merged.google_drive.removedQueue, ["queued-during-sync"]);
  assert.deepEqual(merged.google_drive.syncedFiles, { a: 500 });
  assert.equal(merged.google_drive.lastSuccessfulListAt, 99);
  assert.deepEqual(merged.webdav, latest.webdav);
});

test("ids deleted successfully this pass are not re-added from a concurrent push", () => {
  const latest = makeAllState({
    google_drive: makeState({
      identity: "google@example.com",
      removedQueue: ["deleted-this-pass", "queued-during-sync"]
    })
  });
  const patch = {
    identity: "google@example.com",
    lastSuccessfulListAt: 99,
    syncedFiles: {},
    removedQueue: [],
    hasCompletedInitialSync: true
  };

  const merged = mergeProviderStateWrite(latest, "google_drive", patch, {
    baselineQueue: ["deleted-this-pass"],
    deletedQueueIds: ["deleted-this-pass"]
  });

  assert.deepEqual(merged.google_drive.removedQueue, ["queued-during-sync"]);
});

test("a stale baseline entry cleaned by the pass is not resurrected", () => {
  const latest = makeAllState({
    google_drive: makeState({
      identity: "google@example.com",
      removedQueue: ["stale-baseline"]
    })
  });
  const patch = {
    identity: "google@example.com",
    lastSuccessfulListAt: 99,
    syncedFiles: {},
    removedQueue: [],
    hasCompletedInitialSync: true
  };

  const merged = mergeProviderStateWrite(latest, "google_drive", patch, {
    baselineQueue: ["stale-baseline"],
    deletedQueueIds: []
  });

  assert.deepEqual(merged.google_drive.removedQueue, []);
});
