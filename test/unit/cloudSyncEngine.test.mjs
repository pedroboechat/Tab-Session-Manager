import { test } from "node:test";
import assert from "node:assert/strict";

import { createCloudSyncEngine } from "../../src/common/cloudSyncEngine.js";

const GOOGLE = "google_drive";
const WEBDAV = "webdav";
const IDENTITY = "user@example.com";

const ALL_ENABLED = {
  syncUserSavedSessions: true,
  syncRegularSessions: true,
  syncWinCloseSessions: true,
  syncBrowserExitSessions: true,
  syncRemoteDeletions: true
};

const makeFile = (name, lastEditedTime, extra = {}) => ({
  id: `handle-${name}`,
  name,
  appProperties: { lastEditedTime, tag: [], ...extra }
});

const makeSession = (id, lastEditedTime, tag = []) => ({ id, lastEditedTime, tag });

const makeState = (overrides = {}) => ({
  identity: IDENTITY,
  lastSuccessfulListAt: 1,
  syncedFiles: {},
  removedQueue: [],
  hasCompletedInitialSync: true,
  ...overrides
});

const makeAllState = (provider, overrides = {}, otherProvider = null) => {
  const identity = provider === GOOGLE ? IDENTITY : "https://dav.example.com|alice";
  const allState = {
    [provider]: makeState({ identity, ...overrides })
  };
  if (otherProvider) {
    allState[otherProvider] = makeState({
      identity: otherProvider === GOOGLE ? IDENTITY : "https://dav.example.com|alice"
    });
  }
  return allState;
};

const createHarness = (options = {}) => {
  const provider = options.provider || GOOGLE;
  const identity =
    options.identity !== undefined
      ? options.identity
      : provider === GOOGLE
        ? IDENTITY
        : "https://dav.example.com|alice";
  const context = { provider, identity };
  const files = options.files || [];
  const sessions = options.sessions || [];
  const settings = options.settings || ALL_ENABLED;
  const listResult =
    options.listResult !== undefined
      ? options.listResult
      : { ok: true, complete: true, files, reason: null };

  let storedState = options.allState || {};
  const calls = {
    list: [],
    upload: [],
    download: [],
    delete: [],
    import: [],
    deleteLocal: [],
    notify: [],
    saved: [],
    savedMeta: [],
    reschedule: 0
  };

  const deps = {
    listFiles: async p => {
      calls.list.push(p);
      if (options.onList) options.onList(context, calls);
      if (listResult instanceof Error) throw listResult;
      if (typeof listResult === "function") return listResult(context, calls);
      return listResult;
    },
    upload: async (p, session, fileId) => {
      calls.upload.push({ provider: p, session, fileId });
      if (options.onUpload) options.onUpload(context, calls);
      if (options.uploadFails && options.uploadFails.has(session.id)) {
        throw new Error("upload failed");
      }
    },
    download: async (p, fileId) => {
      calls.download.push({ provider: p, fileId });
      if (options.downloadFails && options.downloadFails.has(fileId)) {
        throw new Error("download failed");
      }
      const downloaded = options.downloadReturns && options.downloadReturns[fileId];
      const matchedFile = files.find(file => file.id === fileId);
      const result = downloaded || makeSession(matchedFile ? matchedFile.name : fileId, 200);
      if (options.onDownload) options.onDownload(context, calls);
      return result;
    },
    delete: async (p, fileId) => {
      calls.delete.push({ provider: p, fileId });
      if (options.onDelete) options.onDelete(context, calls);
      if (options.deleteFails && options.deleteFails.has(fileId)) {
        throw new Error("delete failed");
      }
    },
    getSessions: async () => {
      if (options.onGetSessions) options.onGetSessions(context, calls);
      return sessions;
    },
    loadState: async () => storedState,
    saveState: async (state, meta) => {
      calls.saved.push(state);
      calls.savedMeta.push(meta);
      storedState = state;
    },
    importSession: async (session, isUpdate) => {
      calls.import.push({ session, isUpdate });
    },
    deleteLocalSession: async id => {
      calls.deleteLocal.push(id);
    },
    notifyDeleted: async id => {
      calls.notify.push(id);
    },
    now: () => 123456,
    getContext: () => ({ ...context }),
    reschedule: () => {
      calls.reschedule += 1;
    }
  };

  const engine = createCloudSyncEngine(deps);
  const run = () => engine.run({ provider, identity, settings });

  return {
    engine,
    run,
    calls,
    context,
    getStored: () => storedState,
    provider,
    identity
  };
};

// ---------------------------------------------------------------------------
// List safety
// ---------------------------------------------------------------------------

test("list failure aborts without state writes", async () => {
  const h = createHarness({
    files: [makeFile("f1", 100)],
    listResult: { ok: false, complete: false, files: [], reason: "network_error" }
  });

  const result = await h.run();

  assert.equal(result.status, "listError");
  assert.equal(h.calls.saved.length, 0);
  assert.deepEqual(h.calls.download, []);
  assert.deepEqual(h.calls.upload, []);
  assert.deepEqual(h.calls.delete, []);
  assert.equal(h.calls.reschedule, 1);
});

test("authorization list failure reports signInRequired", async () => {
  const h = createHarness({
    listResult: { ok: false, complete: false, files: [], reason: "401_unauthorized" }
  });

  const result = await h.run();

  assert.equal(result.status, "signInRequired");
  assert.equal(h.calls.saved.length, 0);
});

test("incomplete list aborts without state writes", async () => {
  const h = createHarness({
    allState: makeAllState(GOOGLE, { syncedFiles: { s1: 100 } }),
    listResult: { ok: true, complete: false, files: [makeFile("s1", 100)] }
  });

  const result = await h.run();

  assert.equal(result.status, "incomplete");
  assert.equal(h.calls.saved.length, 0);
  assert.deepEqual(h.calls.delete, []);
});

test("empty list with a populated ledger is suspicious and does not delete with the toggle off", async () => {
  const h = createHarness({
    allState: makeAllState(GOOGLE, { syncedFiles: { s1: 100 } }),
    sessions: [makeSession("s1", 100)],
    files: [],
    settings: { ...ALL_ENABLED, syncRemoteDeletions: false }
  });

  const result = await h.run();

  assert.equal(result.status, "suspicious");
  assert.equal(h.calls.saved.length, 0);
  assert.deepEqual(h.calls.deleteLocal, []);
});

test("partially truncated list is suspicious and does not delete with the toggle off", async () => {
  const h = createHarness({
    allState: makeAllState(GOOGLE, {
      syncedFiles: { s1: 1, s2: 1, s3: 1, s4: 1 }
    }),
    sessions: [
      makeSession("s1", 1),
      makeSession("s2", 1),
      makeSession("s3", 1),
      makeSession("s4", 1)
    ],
    files: [makeFile("s1", 1)],
    settings: { ...ALL_ENABLED, syncRemoteDeletions: false }
  });

  const result = await h.run();

  assert.equal(result.status, "suspicious");
  assert.equal(h.calls.saved.length, 0);
  assert.deepEqual(h.calls.deleteLocal, []);
});

test("WebDAV empty listing deletes ledgered local sessions when remote deletions are enabled", async () => {
  const autoSave = makeSession("auto-save", 100, ["regular"]);
  const userSaved = makeSession("user-saved", 100, ["user"]);
  const h = createHarness({
    provider: WEBDAV,
    allState: makeAllState(WEBDAV, {
      syncedFiles: { "auto-save": 100, "user-saved": 100 },
      hasCompletedInitialSync: true
    }),
    sessions: [autoSave, userSaved],
    files: [],
    listResult: { ok: true, complete: true, files: [] },
    settings: {
      ...ALL_ENABLED,
      syncRemoteDeletions: true
    }
  });

  const result = await h.run();

  assert.equal(result.status, "complete");
  assert.equal(result.deletedLocal, 2);
  assert.deepEqual(h.calls.deleteLocal.sort(), ["auto-save", "user-saved"]);
  assert.deepEqual(h.calls.notify.sort(), ["auto-save", "user-saved"]);
  const saved = h.getStored()[WEBDAV];
  assert.deepEqual(saved.syncedFiles, {});
  assert.equal(saved.hasCompletedInitialSync, true);
});

test("WebDAV empty listing keeps ledgered local sessions when remote deletions are disabled", async () => {
  const autoSave = makeSession("auto-save", 100, ["regular"]);
  const userSaved = makeSession("user-saved", 100, ["user"]);
  const h = createHarness({
    provider: WEBDAV,
    allState: makeAllState(WEBDAV, {
      syncedFiles: { "auto-save": 100, "user-saved": 100 },
      hasCompletedInitialSync: true
    }),
    sessions: [autoSave, userSaved],
    files: [],
    listResult: { ok: true, complete: true, files: [] },
    settings: {
      ...ALL_ENABLED,
      syncRemoteDeletions: false
    }
  });

  const result = await h.run();

  assert.equal(result.status, "suspicious");
  assert.equal(h.calls.saved.length, 0);
  assert.deepEqual(h.calls.deleteLocal, []);
  assert.deepEqual(h.calls.notify, []);
});

// ---------------------------------------------------------------------------
// Provider / identity snapshots
// ---------------------------------------------------------------------------

test("provider change mid-sync aborts before writes and leaves other state alone", async () => {
  const h = createHarness({
    allState: makeAllState(GOOGLE, {}, WEBDAV),
    sessions: [makeSession("s1", 500)],
    files: [],
    onGetSessions: context => {
      context.provider = WEBDAV;
      context.identity = "https://dav.example.com|alice";
    }
  });

  const result = await h.run();

  assert.equal(result.status, "aborted");
  assert.equal(h.calls.saved.length, 0);
  assert.deepEqual(h.calls.upload, []);
  assert.deepEqual(h.calls.download, []);
});

test("identity change mid-sync aborts before writes", async () => {
  const h = createHarness({
    allState: makeAllState(GOOGLE, { syncedFiles: { s1: 100 } }),
    sessions: [makeSession("s1", 100)],
    files: [makeFile("other", 1)],
    onGetSessions: context => {
      context.identity = "other@example.com";
    }
  });

  const result = await h.run();

  assert.equal(result.status, "aborted");
  assert.equal(h.calls.saved.length, 0);
});

// ---------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------

test("download failure skips local deletion but still persists the list timestamp", async () => {
  const h = createHarness({
    allState: makeAllState(GOOGLE, { syncedFiles: { s1: 100, s2: 100 } }),
    sessions: [makeSession("s1", 100), makeSession("s2", 100)],
    files: [makeFile("other", 50)],
    downloadFails: new Set(["handle-other"])
  });

  const result = await h.run();

  assert.equal(result.status, "complete");
  assert.equal(result.downloadFailed, true);
  assert.deepEqual(h.calls.deleteLocal, []);
  assert.equal(h.calls.saved.length, 1);
  const saved = h.getStored()[GOOGLE];
  assert.equal(saved.lastSuccessfulListAt, 123456);
  assert.equal(saved.hasCompletedInitialSync, true);
});

test("download success marks the ledger and imports the session", async () => {
  const downloaded = makeSession("s1", 777);
  const h = createHarness({
    sessions: [],
    files: [makeFile("s1", 700)],
    downloadReturns: { "handle-s1": downloaded }
  });

  const result = await h.run();

  assert.equal(result.status, "complete");
  assert.equal(result.downloaded, 1);
  assert.deepEqual(
    h.calls.import.map(entry => entry.session),
    [downloaded]
  );
  assert.equal(h.calls.import[0].isUpdate, false);
  assert.equal(h.getStored()[GOOGLE].syncedFiles.s1, 777);
});

test("Google file id is used for downloads while the name matches the session id", async () => {
  const file = {
    id: "google-file-handle",
    name: "session-uuid",
    appProperties: { lastEditedTime: 10, tag: [] }
  };
  const h = createHarness({
    sessions: [],
    files: [file],
    downloadReturns: { "google-file-handle": makeSession("session-uuid", 10) }
  });

  await h.run();

  assert.deepEqual(h.calls.download, [{ provider: GOOGLE, fileId: "google-file-handle" }]);
  assert.equal(h.getStored()[GOOGLE].syncedFiles["session-uuid"], 10);
});

test("WebDAV filename id is used for operations while the name matches the session id", async () => {
  const file = {
    id: "session-uuid.json",
    name: "session-uuid",
    appProperties: { lastEditedTime: 10, tag: [] }
  };
  const h = createHarness({
    provider: WEBDAV,
    files: [file],
    sessions: [],
    downloadReturns: { "session-uuid.json": makeSession("session-uuid", 10) }
  });

  await h.run();

  assert.deepEqual(h.calls.download, [{ provider: WEBDAV, fileId: "session-uuid.json" }]);
});

// ---------------------------------------------------------------------------
// Uploads and ledger adoption
// ---------------------------------------------------------------------------

test("a ledger-empty existing cloud file is adopted instead of uploaded", async () => {
  const h = createHarness({
    allState: makeAllState(GOOGLE, { syncedFiles: {} }),
    sessions: [makeSession("s1", 500)],
    files: [makeFile("s1", 100)]
  });

  const result = await h.run();

  assert.equal(result.adopted, 1);
  assert.deepEqual(h.calls.upload, []);
  assert.equal(h.getStored()[GOOGLE].syncedFiles.s1, 100);
});

test("upload failure throws, does not persist, and releases the lock", async () => {
  const uploadFails = new Set(["s1"]);
  const h = createHarness({
    sessions: [makeSession("s1", 500)],
    files: [],
    uploadFails
  });

  await assert.rejects(h.run(), /upload failed/);

  assert.equal(h.calls.saved.length, 0);
  assert.equal(h.calls.reschedule, 1);
  assert.equal(h.engine.getIsSyncing(), false);

  uploadFails.delete("s1");
  const second = await h.run();

  assert.equal(second.status, "complete");
  assert.equal(h.calls.list.length, 2);
  assert.equal(h.calls.upload.length, 2);
  assert.equal(h.calls.saved.length, 1);
  assert.equal(h.getStored()[GOOGLE].syncedFiles.s1, 500);
});

test("an unedited session missing from the cloud is not re-uploaded with the toggle off", async () => {
  const h = createHarness({
    allState: makeAllState(GOOGLE, { syncedFiles: { s1: 100 } }),
    sessions: [makeSession("s1", 100)],
    files: [makeFile("other", 1)],
    settings: { ...ALL_ENABLED, syncRemoteDeletions: false }
  });

  await h.run();

  assert.deepEqual(h.calls.upload, []);
  assert.deepEqual(h.calls.deleteLocal, []);
});

test("an unedited session missing from the cloud is not re-uploaded with the toggle on", async () => {
  const h = createHarness({
    allState: makeAllState(GOOGLE, { syncedFiles: { s1: 100 } }),
    sessions: [makeSession("s1", 100)],
    files: [makeFile("other", 1)],
    settings: { ...ALL_ENABLED, syncRemoteDeletions: true }
  });

  await h.run();

  assert.deepEqual(h.calls.upload, []);
  assert.deepEqual(h.calls.deleteLocal, ["s1"]);
});

test("a locally edited session missing from the cloud is uploaded", async () => {
  const session = makeSession("s1", 200);
  const h = createHarness({
    allState: makeAllState(GOOGLE, { syncedFiles: { s1: 100 } }),
    sessions: [session],
    files: [makeFile("other", 1)],
    settings: { ...ALL_ENABLED, syncRemoteDeletions: false }
  });

  await h.run();

  assert.equal(h.calls.upload.length, 1);
  assert.equal(h.calls.upload[0].session, session);
  assert.equal(h.calls.upload[0].fileId, "");
  assert.equal(h.getStored()[GOOGLE].syncedFiles.s1, 200);
});

// ---------------------------------------------------------------------------
// Remote deletes and queue cleanup
// ---------------------------------------------------------------------------

test("remote 404-as-success clears the queue and ledger entry", async () => {
  const h = createHarness({
    allState: makeAllState(GOOGLE, {
      syncedFiles: { s1: 100 },
      removedQueue: ["s1"]
    }),
    sessions: [],
    files: [makeFile("s1", 100)]
  });

  const result = await h.run();

  assert.equal(result.deletedRemote, 1);
  assert.deepEqual(h.calls.delete, [{ provider: GOOGLE, fileId: "handle-s1" }]);
  const saved = h.getStored()[GOOGLE];
  assert.deepEqual(saved.removedQueue, []);
  assert.equal(Object.prototype.hasOwnProperty.call(saved.syncedFiles, "s1"), false);
});

test("a stale queue entry with no cloud file and no local session is cleared", async () => {
  const h = createHarness({
    allState: makeAllState(GOOGLE, { removedQueue: ["stale"] }),
    sessions: [],
    files: []
  });

  await h.run();

  assert.deepEqual(h.getStored()[GOOGLE].removedQueue, []);
  assert.deepEqual(h.calls.delete, []);
});

test("remote deletions are opt-in for local sessions", async () => {
  const off = createHarness({
    allState: makeAllState(GOOGLE, { syncedFiles: { s1: 100 } }),
    sessions: [makeSession("s1", 100)],
    files: [makeFile("other", 1)],
    settings: { ...ALL_ENABLED, syncRemoteDeletions: false }
  });
  await off.run();
  assert.deepEqual(off.calls.deleteLocal, []);

  const on = createHarness({
    allState: makeAllState(GOOGLE, { syncedFiles: { s1: 100 } }),
    sessions: [makeSession("s1", 100)],
    files: [makeFile("other", 1)],
    settings: { ...ALL_ENABLED, syncRemoteDeletions: true }
  });
  await on.run();
  assert.deepEqual(on.calls.deleteLocal, ["s1"]);
  assert.deepEqual(on.calls.notify, ["s1"]);
});

// ---------------------------------------------------------------------------
// Scheduling and lock
// ---------------------------------------------------------------------------

test("a successful run reschedules auto-sync exactly once", async () => {
  const h = createHarness({ sessions: [], files: [] });

  const result = await h.run();

  assert.equal(result.status, "complete");
  assert.equal(h.calls.reschedule, 1);
  assert.equal(h.engine.getIsSyncing(), false);
});

test("a second run while locked is skipped and does not reschedule", async () => {
  let releaseList;
  const listGate = new Promise(resolve => {
    releaseList = resolve;
  });
  const h = createHarness({
    sessions: [],
    files: [],
    listResult: async () => {
      await listGate;
      return { ok: true, complete: true, files: [], reason: null };
    }
  });

  const first = h.run();
  const second = await h.run();

  assert.equal(second.status, "skipped");
  releaseList();
  const firstResult = await first;

  assert.equal(firstResult.status, "complete");
  assert.equal(h.calls.list.length, 1);
  assert.equal(h.calls.reschedule, 1);
});

// ---------------------------------------------------------------------------
// Final-review blockers
// ---------------------------------------------------------------------------

test("a downloaded payload whose id does not match the listed name is skipped", async () => {
  const h = createHarness({
    allState: makeAllState(GOOGLE, { syncedFiles: { s1: 100 } }),
    sessions: [makeSession("s1", 100)],
    files: [makeFile("s1", 700)],
    downloadReturns: { "handle-s1": makeSession("different-id", 777) }
  });

  const result = await h.run();

  assert.equal(result.status, "complete");
  assert.equal(result.downloadFailed, true);
  assert.equal(result.downloaded, 0);
  assert.deepEqual(h.calls.import, []);
  // The ledger must not be advanced to the mismatched payload.
  assert.equal(h.getStored()[GOOGLE].syncedFiles.s1, 100);
});

test("a same-provider identity change aborts before the next download", async () => {
  let downloads = 0;
  const h = createHarness({
    sessions: [],
    files: [makeFile("a", 1), makeFile("b", 1)],
    onDownload: context => {
      downloads += 1;
      if (downloads === 1) context.identity = "other@example.com";
    }
  });

  const result = await h.run();

  assert.equal(result.status, "aborted");
  assert.equal(result.reason, "context_changed");
  assert.equal(h.calls.download.length, 1);
  assert.equal(h.calls.saved.length, 0);
});

test("a same-provider identity change aborts before the next upload", async () => {
  let uploads = 0;
  const h = createHarness({
    sessions: [makeSession("a", 500), makeSession("b", 500)],
    files: [],
    onUpload: context => {
      uploads += 1;
      if (uploads === 1) context.identity = "other@example.com";
    }
  });

  const result = await h.run();

  assert.equal(result.status, "aborted");
  assert.equal(h.calls.upload.length, 1);
  assert.equal(h.calls.saved.length, 0);
});

test("a same-provider identity change aborts before the next remote delete", async () => {
  let deletes = 0;
  const h = createHarness({
    allState: makeAllState(GOOGLE, {
      syncedFiles: { a: 100, b: 100 },
      removedQueue: ["a", "b"]
    }),
    sessions: [],
    files: [makeFile("a", 100), makeFile("b", 100)],
    onDelete: context => {
      deletes += 1;
      if (deletes === 1) context.identity = "other@example.com";
    }
  });

  const result = await h.run();

  assert.equal(result.status, "aborted");
  assert.equal(h.calls.delete.length, 1);
  assert.equal(h.calls.saved.length, 0);
});

test("saveState receives the baseline queue and successfully deleted ids", async () => {
  const h = createHarness({
    allState: makeAllState(GOOGLE, {
      syncedFiles: { s1: 100 },
      removedQueue: ["s1"]
    }),
    sessions: [],
    files: [makeFile("s1", 100)]
  });

  await h.run();

  assert.deepEqual(h.calls.savedMeta[0], {
    provider: GOOGLE,
    baselineQueue: ["s1"],
    deletedQueueIds: ["s1"]
  });
});
