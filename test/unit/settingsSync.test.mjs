import { test } from "node:test";
import assert from "node:assert/strict";

import { createSettingsSync, SETTINGS_META_KEY } from "../../src/common/settingsSync.js";
import { sanitizeSettingsForExport } from "../../src/common/settingsPrivacy.js";
import {
  withProviderState,
  mergeProviderStateWrite
} from "../../src/common/cloudSyncStateModel.js";

const SECRET = "super-secret-webdav-password";
const WEBDAV_PASSWORD_ID = "webdavPassword";

const clone = value => structuredClone(value);

/**
 * Serialize writes into one shared "storage" object so a second context can
 * receive exactly the snapshot that was written, including its metadata.
 */
const createHarness = () => {
  const stored = { Settings: {} };
  const makeContext = writerId => {
    const writes = [];
    const sync = createSettingsSync({
      writerId,
      persist: async snapshot => {
        const persisted = clone(snapshot);
        writes.push(persisted);
        stored.Settings = persisted;
        return clone(persisted);
      }
    });
    return { sync, writes };
  };
  return { stored, makeContext };
};

test("cross-context revert: A writes S1, B writes S2, B writes S1 again, A adopts S1", async () => {
  const { makeContext } = createHarness();
  const A = makeContext("writer-a").sync;
  const B = makeContext("writer-b").sync;

  const s1 = await A.set("cloudProvider", "google_drive");
  assert.deepEqual(s1[SETTINGS_META_KEY], { writerId: "writer-a", seq: 1 });

  // A must ignore its own echo, even though it matches the current snapshot.
  assert.deepEqual(A.applyChange(s1), { status: "ignored", reason: "self-echo" });
  assert.equal(A.get("cloudProvider"), "google_drive");

  B.load(s1);
  const s2 = await B.set("cloudProvider", "webdav");
  assert.deepEqual(s2[SETTINGS_META_KEY], { writerId: "writer-b", seq: 1 });
  assert.deepEqual(A.applyChange(s2), { status: "applied", reason: "external" });
  assert.equal(A.get("cloudProvider"), "webdav");

  // B switches the provider back. The settings now equal A's old S1 snapshot,
  // but the metadata identifies writer-b, so A must adopt the revert.
  const s1Again = await B.set("cloudProvider", "google_drive");
  assert.deepEqual(s1Again[SETTINGS_META_KEY], { writerId: "writer-b", seq: 2 });
  assert.equal(s1Again.cloudProvider, s1.cloudProvider);

  assert.deepEqual(A.applyChange(s1Again), { status: "applied", reason: "external" });
  assert.equal(A.get("cloudProvider"), "google_drive");
});

test("a delayed echo of this context's own earlier write is ignored", async () => {
  const { makeContext } = createHarness();
  const context = makeContext("writer-a");
  const sync = context.sync;

  await sync.set("webdavServerUrl", "http://dav.example.com/");
  await sync.set("webdavUsername", "tester");
  await sync.set(WEBDAV_PASSWORD_ID, SECRET);

  const [serverUrlEcho, usernameEcho] = context.writes;

  // Both echoes are from the same writer with older seq values.
  assert.deepEqual(sync.applyChange(serverUrlEcho), {
    status: "ignored",
    reason: "self-echo"
  });
  assert.deepEqual(sync.applyChange(usernameEcho), {
    status: "ignored",
    reason: "self-echo"
  });

  assert.deepEqual(sync.getSnapshot(), {
    webdavServerUrl: "http://dav.example.com/",
    webdavUsername: "tester",
    webdavPassword: SECRET
  });
  assert.equal(sync.get(WEBDAV_PASSWORD_ID), SECRET);
});

test("a newer external settings change is adopted and is not clobbered by an old self echo", async () => {
  const { makeContext } = createHarness();
  const A = makeContext("writer-a").sync;
  const B = makeContext("writer-b").sync;

  const baseline = await A.set("webdavUsername", "tester");
  B.load(baseline);
  const external = await B.set("theme", "dark");

  assert.deepEqual(A.applyChange(external), { status: "applied", reason: "external" });
  assert.deepEqual(A.getSnapshot(), { webdavUsername: "tester", theme: "dark" });

  // A delayed echo of A's older snapshot must not undo the external update.
  assert.deepEqual(A.applyChange(baseline), { status: "ignored", reason: "self-echo" });
  assert.deepEqual(A.getSnapshot(), { webdavUsername: "tester", theme: "dark" });
});

test("simultaneous writes are serialized and the final snapshot keeps every key", async () => {
  const { makeContext } = createHarness();
  const { sync, writes } = makeContext("writer-a");

  await Promise.all([
    sync.set("webdavServerUrl", "http://127.0.0.1:8080/dav/"),
    sync.set("webdavUsername", "tester"),
    sync.set(WEBDAV_PASSWORD_ID, SECRET),
    sync.set("webdavSignedIn", true),
    sync.set("cloudProvider", "webdav")
  ]);

  assert.deepEqual(sync.getSnapshot(), {
    webdavServerUrl: "http://127.0.0.1:8080/dav/",
    webdavUsername: "tester",
    webdavPassword: SECRET,
    webdavSignedIn: true,
    cloudProvider: "webdav"
  });

  assert.deepEqual(
    writes.map(write => write[SETTINGS_META_KEY].seq),
    [1, 2, 3, 4, 5]
  );
  for (const write of writes) {
    assert.equal(write[SETTINGS_META_KEY].writerId, "writer-a");
  }
  assert.deepEqual(writes.at(-1).webdavPassword, SECRET);
  // The exposed snapshot never contains the internal metadata.
  assert.equal(Object.prototype.hasOwnProperty.call(sync.getSnapshot(), SETTINGS_META_KEY), false);
});

test("init loads the persisted sequence so the next write stays monotonic", async () => {
  const { stored, makeContext } = createHarness();
  const first = makeContext("writer-a").sync;
  await first.set("a", 1);
  await first.set("b", 2);
  await first.set("c", 3);

  const rehydrated = makeContext("writer-a").sync;
  rehydrated.load(stored.Settings);
  assert.equal(rehydrated.getRevision(), 3);

  const next = await rehydrated.set("d", 4);
  assert.deepEqual(next[SETTINGS_META_KEY], { writerId: "writer-a", seq: 4 });
});

test("metadata is persisted but excluded from getSnapshot and export output", async () => {
  const { makeContext } = createHarness();
  const context = makeContext("writer-a");
  const persisted = await context.sync.set(WEBDAV_PASSWORD_ID, SECRET);

  assert.deepEqual(persisted[SETTINGS_META_KEY], { writerId: "writer-a", seq: 1 });
  assert.equal(persisted.webdavPassword, SECRET);

  const snapshot = context.sync.getSnapshot();
  assert.equal(Object.prototype.hasOwnProperty.call(snapshot, SETTINGS_META_KEY), false);
  assert.equal(snapshot[WEBDAV_PASSWORD_ID], SECRET);

  // exportSettings() builds only known setting ids; simulate that view and
  // verify the metadata and secrets never reach the exported JSON.
  const exported = sanitizeSettingsForExport(snapshot);
  assert.equal(Object.prototype.hasOwnProperty.call(exported, SETTINGS_META_KEY), false);
  const serialized = JSON.stringify(exported);
  assert.equal(serialized.includes(SETTINGS_META_KEY), false);
  assert.equal(serialized.includes("writer-a"), false);
  assert.equal(serialized.includes(SECRET), false);
});

test("no metadata or secret values are printed", async () => {
  const methods = ["log", "info", "warn", "error", "debug", "trace"];
  const originals = new Map();
  const printed = [];
  for (const method of methods) {
    originals.set(method, console[method]);
    console[method] = (...args) => {
      printed.push(args.map(String).join(" "));
    };
  }

  try {
    const { makeContext } = createHarness();
    const A = makeContext("writer-a").sync;
    const B = makeContext("writer-b").sync;
    const first = await A.set(WEBDAV_PASSWORD_ID, SECRET);
    B.load(first);
    const external = await B.set("cloudProvider", "webdav");
    A.applyChange(first);
    A.applyChange(external);
  } finally {
    for (const method of methods) console[method] = originals.get(method);
  }

  assert.deepEqual(printed, []);
  for (const line of printed) {
    assert.equal(line.includes(SECRET), false);
    assert.equal(line.includes(SETTINGS_META_KEY), false);
    assert.equal(line.includes("writer-"), false);
  }
});

test("a persist failure does not break later queued writes", async () => {
  let attempt = 0;
  const persisted = [];
  const sync = createSettingsSync({
    writerId: "writer-a",
    persist: async snapshot => {
      attempt += 1;
      if (attempt === 1) throw new Error("storage unavailable");
      persisted.push(clone(snapshot));
    }
  });

  await assert.rejects(sync.set("a", 1), /storage unavailable/);
  await sync.set("b", 2);

  assert.deepEqual(sync.getSnapshot(), { a: 1, b: 2 });
  assert.deepEqual(persisted.at(-1), {
    a: 1,
    b: 2,
    [SETTINGS_META_KEY]: { writerId: "writer-a", seq: 2 }
  });
});

test("invalid-change and missing-metadata snapshots are adopted safely", async () => {
  const { makeContext } = createHarness();
  const sync = makeContext("writer-a").sync;
  await sync.set("theme", "dark");

  // A legacy/external snapshot without metadata is still adopted.
  assert.deepEqual(sync.applyChange({ theme: "light" }), {
    status: "applied",
    reason: "external"
  });
  assert.deepEqual(sync.getSnapshot(), { theme: "light" });

  assert.deepEqual(sync.applyChange(null), { status: "applied", reason: "external" });
  assert.deepEqual(sync.getSnapshot(), {});
});

test("a removedQueue push during a sync survives the sync state write", async () => {
  const { makeContext } = createHarness();
  const { sync } = makeContext("writer-a");

  const googleState = {
    identity: "user@example.com",
    lastSuccessfulListAt: 1,
    syncedFiles: {},
    removedQueue: [],
    hasCompletedInitialSync: true
  };
  const webdavState = {
    identity: "https://dav.example.com|alice",
    lastSuccessfulListAt: 2,
    syncedFiles: { remote: 5 },
    removedQueue: [],
    hasCompletedInitialSync: true
  };
  await sync.set("cloudSyncState", {
    google_drive: googleState,
    webdav: webdavState
  });

  // The sync pass snapshots state at start.
  const start = clone(sync.get("cloudSyncState"));

  // A local deletion queues a remote removal while the pass is still running.
  await sync.update("cloudSyncState", latest =>
    withProviderState(latest, "google_drive", {
      removedQueue: ["deleted-during-sync"]
    })
  );

  // The pass commits its stale patch through the merge seam.
  const patch = {
    ...start.google_drive,
    lastSuccessfulListAt: 99,
    syncedFiles: { synced: 10 }
  };
  await sync.update("cloudSyncState", latest =>
    mergeProviderStateWrite(latest, "google_drive", patch, {
      baselineQueue: start.google_drive.removedQueue,
      deletedQueueIds: []
    })
  );

  const finalState = sync.get("cloudSyncState");
  assert.deepEqual(finalState.google_drive.removedQueue, ["deleted-during-sync"]);
  assert.deepEqual(finalState.google_drive.syncedFiles, { synced: 10 });
  assert.equal(finalState.google_drive.lastSuccessfulListAt, 99);
  assert.deepEqual(finalState.webdav, webdavState);
});
