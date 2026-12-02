import { test } from "node:test";
import assert from "node:assert/strict";

import {
  getShouldDownloadFiles,
  getShouldUploadSessions,
  getShouldRemoveFiles,
  getShouldDeleteSessions,
  isFileListSuspicious,
  getLedgerAdoptions,
  getQueueCleanup
} from "../../src/common/cloudSyncPlan.js";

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
  identity: "identity",
  lastSuccessfulListAt: 0,
  syncedFiles: {},
  removedQueue: [],
  hasCompletedInitialSync: true,
  ...overrides
});

// ---------------------------------------------------------------------------
// getShouldUploadSessions
// ---------------------------------------------------------------------------

test("uploads a brand new local session that has no cloud file and no ledger entry", () => {
  const sessions = [makeSession("s1", 100)];
  assert.deepEqual(getShouldUploadSessions([], sessions, makeState(), ALL_ENABLED), sessions);
});

test("uploads a locally edited session that is missing from the cloud but present in the ledger", () => {
  const sessions = [makeSession("s1", 200)];
  const state = makeState({ syncedFiles: { s1: 100 } });
  assert.deepEqual(getShouldUploadSessions([], sessions, state, ALL_ENABLED), sessions);
});

test("does not re-upload an unedited session missing from the cloud, toggle off", () => {
  const sessions = [makeSession("s1", 100)];
  const state = makeState({ syncedFiles: { s1: 100 } });
  assert.deepEqual(
    getShouldUploadSessions([], sessions, state, { ...ALL_ENABLED, syncRemoteDeletions: false }),
    []
  );
});

test("does not re-upload an unedited session missing from the cloud, toggle on", () => {
  const sessions = [makeSession("s1", 99)];
  const state = makeState({ syncedFiles: { s1: 100 } });
  assert.deepEqual(getShouldUploadSessions([], sessions, state, ALL_ENABLED), []);
});

test("does not upload a session whose id matches an existing cloud file but has no ledger entry (adopt)", () => {
  const sessions = [makeSession("s1", 500)];
  const files = [makeFile("s1", 100)];
  assert.deepEqual(getShouldUploadSessions(files, sessions, makeState(), ALL_ENABLED), []);
});

test("adopts a newer cloud file instead of overwriting it when the ledger is empty", () => {
  const sessions = [makeSession("s1", 50)];
  const files = [makeFile("s1", 500)];
  assert.deepEqual(getShouldUploadSessions(files, sessions, makeState(), ALL_ENABLED), []);
});

test("uploads when the local session is newer than both the ledger and the cloud file", () => {
  const sessions = [makeSession("s1", 300)];
  const files = [makeFile("s1", 200)];
  const state = makeState({ syncedFiles: { s1: 100 } });
  assert.deepEqual(getShouldUploadSessions(files, sessions, state, ALL_ENABLED), sessions);
});

test("does not upload when the local session is newer than the ledger but older than the cloud file", () => {
  const sessions = [makeSession("s1", 150)];
  const files = [makeFile("s1", 200)];
  const state = makeState({ syncedFiles: { s1: 100 } });
  assert.deepEqual(getShouldUploadSessions(files, sessions, state, ALL_ENABLED), []);
});

test("does not upload when the local session is not newer than the ledger", () => {
  const sessions = [makeSession("s1", 100)];
  const files = [makeFile("s1", 50)];
  const state = makeState({ syncedFiles: { s1: 100 } });
  assert.deepEqual(getShouldUploadSessions(files, sessions, state, ALL_ENABLED), []);
});

test("uploads when local equals the cloud file but is newer than the ledger", () => {
  const sessions = [makeSession("s1", 200)];
  const files = [makeFile("s1", 100)];
  const state = makeState({ syncedFiles: { s1: 100 } });
  assert.deepEqual(getShouldUploadSessions(files, sessions, state, ALL_ENABLED), sessions);
});

test("treats a missing appProperties.lastEditedTime as zero", () => {
  const sessions = [makeSession("s1", 10)];
  const files = [{ id: "handle", name: "s1", appProperties: {} }];
  const state = makeState({ syncedFiles: { s1: 5 } });
  assert.deepEqual(getShouldUploadSessions(files, sessions, state, ALL_ENABLED), sessions);
});

test("never uploads a disabled session type", () => {
  const sessions = [makeSession("s1", 200, ["regular"])];
  const settings = { ...ALL_ENABLED, syncRegularSessions: false };
  assert.deepEqual(getShouldUploadSessions([], sessions, makeState(), settings), []);
});

test("never uploads temp sessions", () => {
  const sessions = [makeSession("s1", 200, ["browserExit", "temp"])];
  assert.deepEqual(getShouldUploadSessions([], sessions, makeState(), ALL_ENABLED), []);
});

test("matches sessions by file.name, not file.id (Google id differs from name)", () => {
  // A Google file whose provider handle (id) differs from the session id (name).
  const sessions = [makeSession("s1", 999)];
  const files = [{ id: "google-drive-handle", name: "s1", appProperties: { lastEditedTime: 1 } }];
  // No ledger entry -> adopt, no upload, even though lastEditedTime is much newer.
  assert.deepEqual(getShouldUploadSessions(files, sessions, makeState(), ALL_ENABLED), []);
});

test("does not treat file.id equal to the session id as a name match", () => {
  const sessions = [makeSession("s1", 100)];
  const files = [{ id: "s1", name: "different-name", appProperties: { lastEditedTime: 50 } }];
  // file.name !== session.id, so this is a brand new local session.
  assert.deepEqual(getShouldUploadSessions(files, sessions, makeState(), ALL_ENABLED), sessions);
});

test("matches WebDAV file.id as a filename while matching on file.name (uuid)", () => {
  const uuid = "3f4c0b0e-1f0e-4f4e-9c7a-2f7f4c1d9a11";
  const sessions = [makeSession(uuid, 999)];
  const files = [{ id: `${uuid}.json`, name: uuid, appProperties: { lastEditedTime: 1 } }];
  assert.deepEqual(getShouldUploadSessions(files, sessions, makeState(), ALL_ENABLED), []);
});

// ---------------------------------------------------------------------------
// getShouldDeleteSessions
// ---------------------------------------------------------------------------

test("deletes a previously synced, unedited session missing from a complete list", () => {
  const sessions = [makeSession("s1", 100)];
  const state = makeState({ syncedFiles: { s1: 100 } });
  assert.deepEqual(
    getShouldDeleteSessions([makeFile("s2", 1)], sessions, state, ALL_ENABLED),
    sessions
  );
});

test("deletes when local equals the ledger time", () => {
  const sessions = [makeSession("s1", 100)];
  const state = makeState({ syncedFiles: { s1: 100 } });
  assert.deepEqual(
    getShouldDeleteSessions([makeFile("s2", 1)], sessions, state, ALL_ENABLED),
    sessions
  );
});

test("does not delete when syncRemoteDeletions is off, even with a complete list", () => {
  const sessions = [makeSession("s1", 100)];
  const state = makeState({ syncedFiles: { s1: 100 } });
  assert.deepEqual(
    getShouldDeleteSessions([makeFile("s2", 1)], sessions, state, {
      ...ALL_ENABLED,
      syncRemoteDeletions: false
    }),
    []
  );
});

test("does not delete before the initial sync completes", () => {
  const sessions = [makeSession("s1", 100)];
  const state = makeState({ syncedFiles: { s1: 100 }, hasCompletedInitialSync: false });
  assert.deepEqual(getShouldDeleteSessions([makeFile("s2", 1)], sessions, state, ALL_ENABLED), []);
});

test("does not delete on an empty cloud list with remote deletions disabled", () => {
  const sessions = [makeSession("s1", 100)];
  const state = makeState({ syncedFiles: { s1: 100 } });
  assert.deepEqual(
    getShouldDeleteSessions([], sessions, state, { ...ALL_ENABLED, syncRemoteDeletions: false }),
    []
  );
});

test("deletes on an empty cloud list when remote deletions are enabled", () => {
  const sessions = [makeSession("s1", 100)];
  const state = makeState({ syncedFiles: { s1: 100 } });
  assert.deepEqual(getShouldDeleteSessions([], sessions, state, ALL_ENABLED), sessions);
});

test("deletes missing ledgered sessions from a majority-shrunken list when enabled", () => {
  const sessions = [
    makeSession("s1", 1),
    makeSession("s2", 1),
    makeSession("s3", 1),
    makeSession("s4", 1)
  ];
  const state = makeState({ syncedFiles: { s1: 1, s2: 1, s3: 1, s4: 1 } });
  const files = [makeFile("s1", 1)];
  assert.deepEqual(getShouldDeleteSessions(files, sessions, state, ALL_ENABLED), [
    sessions[1],
    sessions[2],
    sessions[3]
  ]);
});

test("suppresses majority-shrunken deletion when remote deletions are disabled", () => {
  const sessions = [
    makeSession("s1", 1),
    makeSession("s2", 1),
    makeSession("s3", 1),
    makeSession("s4", 1)
  ];
  const state = makeState({ syncedFiles: { s1: 1, s2: 1, s3: 1, s4: 1 } });
  const files = [makeFile("s1", 1)];
  assert.deepEqual(
    getShouldDeleteSessions(files, sessions, state, {
      ...ALL_ENABLED,
      syncRemoteDeletions: false
    }),
    []
  );
});

test("does not delete when the cloud list only has malformed entries and the toggle is off", () => {
  const sessions = [makeSession("s1", 100)];
  const state = makeState({ syncedFiles: { s1: 100 } });
  const files = [{ id: "no-name" }, { name: "", id: "empty-name" }];
  assert.deepEqual(
    getShouldDeleteSessions(files, sessions, state, {
      ...ALL_ENABLED,
      syncRemoteDeletions: false
    }),
    []
  );
});

test("does not delete a session that has no ledger entry", () => {
  const sessions = [makeSession("s1", 100)];
  assert.deepEqual(
    getShouldDeleteSessions([makeFile("s2", 1)], sessions, makeState(), ALL_ENABLED),
    []
  );
});

test("does not delete a session edited after the ledger time", () => {
  const sessions = [makeSession("s1", 200)];
  const state = makeState({ syncedFiles: { s1: 100 } });
  assert.deepEqual(getShouldDeleteSessions([makeFile("s2", 1)], sessions, state, ALL_ENABLED), []);
});

test("does not delete a session that still exists in the cloud", () => {
  const sessions = [makeSession("s1", 100)];
  const state = makeState({ syncedFiles: { s1: 100 } });
  assert.deepEqual(
    getShouldDeleteSessions([makeFile("s1", 100), makeFile("s2", 1)], sessions, state, ALL_ENABLED),
    []
  );
});

test("does not delete a session queued for local removal", () => {
  const sessions = [makeSession("s1", 100)];
  const state = makeState({ syncedFiles: { s1: 100 }, removedQueue: ["s1"] });
  assert.deepEqual(getShouldDeleteSessions([makeFile("s2", 1)], sessions, state, ALL_ENABLED), []);
});

test("does not delete a disabled session type", () => {
  const sessions = [makeSession("s1", 100, ["regular"])];
  const state = makeState({ syncedFiles: { s1: 100 } });
  const settings = { ...ALL_ENABLED, syncRegularSessions: false };
  assert.deepEqual(getShouldDeleteSessions([makeFile("s2", 1)], sessions, state, settings), []);
});

test("never deletes temp sessions", () => {
  const sessions = [makeSession("s1", 100, ["temp"])];
  const state = makeState({ syncedFiles: { s1: 100 } });
  assert.deepEqual(getShouldDeleteSessions([makeFile("s2", 1)], sessions, state, ALL_ENABLED), []);
});

test("upload and delete predicates are mutually exclusive for a missing, edited session", () => {
  const sessions = [makeSession("s1", 200)];
  const state = makeState({ syncedFiles: { s1: 100 }, hasCompletedInitialSync: true });
  const files = [makeFile("s2", 1)];
  assert.deepEqual(getShouldUploadSessions(files, sessions, state, ALL_ENABLED), sessions);
  assert.deepEqual(getShouldDeleteSessions(files, sessions, state, ALL_ENABLED), []);
});

test("upload and delete predicates are mutually exclusive for a missing, unedited session", () => {
  const sessions = [makeSession("s1", 100)];
  const state = makeState({ syncedFiles: { s1: 100 }, hasCompletedInitialSync: true });
  const files = [makeFile("s2", 1)];
  assert.deepEqual(getShouldUploadSessions(files, sessions, state, ALL_ENABLED), []);
  assert.deepEqual(getShouldDeleteSessions(files, sessions, state, ALL_ENABLED), sessions);
});

// ---------------------------------------------------------------------------
// getShouldRemoveFiles
// ---------------------------------------------------------------------------

test("removes a queued cloud file that no longer exists locally", () => {
  const files = [makeFile("s1", 1), makeFile("s2", 2)];
  const result = getShouldRemoveFiles(files, [], ["s1"]);
  assert.deepEqual(result, [files[0]]);
});

test("does not remove a queued cloud file that still exists locally", () => {
  const files = [makeFile("s1", 1)];
  assert.deepEqual(getShouldRemoveFiles(files, [makeSession("s1", 1)], ["s1"]), []);
});

test("returns nothing when a queued id has no cloud file", () => {
  assert.deepEqual(getShouldRemoveFiles([makeFile("s2", 1)], [], ["s1"]), []);
});

test("does not remove files that are not queued", () => {
  assert.deepEqual(getShouldRemoveFiles([makeFile("s1", 1)], [], []), []);
});

test("cloud removal is not gated by the syncRemoteDeletions toggle", () => {
  const files = [makeFile("s1", 1)];
  const settings = { ...ALL_ENABLED, syncRemoteDeletions: false };
  // getShouldRemoveFiles has no settings dependency by design.
  assert.equal(settings.syncRemoteDeletions, false);
  assert.deepEqual(getShouldRemoveFiles(files, [], ["s1"]), files);
});

// ---------------------------------------------------------------------------
// getShouldDownloadFiles
// ---------------------------------------------------------------------------

test("downloads a cloud file that has no matching local session", () => {
  const files = [makeFile("s1", 10)];
  assert.deepEqual(getShouldDownloadFiles(files, [], ALL_ENABLED), files);
});

test("downloads a cloud file newer than the matching local session", () => {
  const files = [makeFile("s1", 200)];
  const sessions = [makeSession("s1", 100)];
  assert.deepEqual(getShouldDownloadFiles(files, sessions, ALL_ENABLED), files);
});

test("does not download a cloud file older than or equal to the local session", () => {
  const sessions = [makeSession("s1", 100)];
  assert.deepEqual(getShouldDownloadFiles([makeFile("s1", 100)], sessions, ALL_ENABLED), []);
  assert.deepEqual(getShouldDownloadFiles([makeFile("s1", 50)], sessions, ALL_ENABLED), []);
});

test("does not download files already flagged for removal", () => {
  const files = [makeFile("s1", 10)];
  assert.deepEqual(getShouldDownloadFiles(files, [], ALL_ENABLED, files), []);
});

test("does not download a disabled session type", () => {
  const files = [makeFile("s1", 10, { tag: ["regular"] })];
  const settings = { ...ALL_ENABLED, syncRegularSessions: false };
  assert.deepEqual(getShouldDownloadFiles(files, [], settings), []);
});

test("does not download temp files", () => {
  const files = [makeFile("s1", 10, { tag: ["browserExit", "temp"] })];
  assert.deepEqual(getShouldDownloadFiles(files, [], ALL_ENABLED), []);
});

test("treats a file without tags as a user-saved session", () => {
  const files = [{ id: "handle", name: "s1", appProperties: { lastEditedTime: 10 } }];
  const settings = { ...ALL_ENABLED, syncUserSavedSessions: false };
  assert.deepEqual(getShouldDownloadFiles(files, [], settings), []);
});

test("ignores malformed non-TSM file records without a usable name", () => {
  const files = [
    { id: "no-name" },
    { id: "empty", name: "" },
    { id: "number", name: 42 },
    makeFile("good", 1)
  ];
  assert.deepEqual(getShouldDownloadFiles(files, [], ALL_ENABLED), [makeFile("good", 1)]);
});

test("downloads by file.name even when file.id is a different provider handle", () => {
  const file = { id: "gdrive-id-xyz", name: "s1", appProperties: { lastEditedTime: 200 } };
  const sessions = [makeSession("s1", 100)];
  assert.deepEqual(getShouldDownloadFiles([file], sessions, ALL_ENABLED), [file]);
});

// ---------------------------------------------------------------------------
// isFileListSuspicious
// ---------------------------------------------------------------------------

test("isFileListSuspicious is false before the initial sync completes", () => {
  const state = makeState({ syncedFiles: { s1: 1 }, hasCompletedInitialSync: false });
  assert.equal(isFileListSuspicious([], state), false);
});

test("isFileListSuspicious is false when both the list and ledger are empty", () => {
  assert.equal(isFileListSuspicious([], makeState()), false);
});

test("isFileListSuspicious flags an empty list while the ledger is non-empty", () => {
  const state = makeState({ syncedFiles: { s1: 1 } });
  assert.equal(isFileListSuspicious([], state), true);
});

test("isFileListSuspicious flags an empty list while the ledger is non-empty with the toggle off", () => {
  const state = makeState({ syncedFiles: { s1: 1 } });
  assert.equal(isFileListSuspicious([], state, { syncRemoteDeletions: false }), true);
});

test("isFileListSuspicious accepts an empty list when remote deletions are enabled", () => {
  const state = makeState({ syncedFiles: { s1: 1 } });
  assert.equal(isFileListSuspicious([], state, { syncRemoteDeletions: true }), false);
});

test("isFileListSuspicious flags a 10 -> 4 partial list", () => {
  const syncedFiles = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`s${i}`, 1]));
  const files = Array.from({ length: 4 }, (_, i) => makeFile(`s${i}`, 1));
  assert.equal(isFileListSuspicious(files, makeState({ syncedFiles })), true);
});

test("isFileListSuspicious accepts a majority-shrunken list when remote deletions are enabled", () => {
  const syncedFiles = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`s${i}`, 1]));
  const files = Array.from({ length: 4 }, (_, i) => makeFile(`s${i}`, 1));
  assert.equal(
    isFileListSuspicious(files, makeState({ syncedFiles }), { syncRemoteDeletions: true }),
    false
  );
});

test("isFileListSuspicious accepts a 10 -> 5 list (exactly half present)", () => {
  const syncedFiles = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`s${i}`, 1]));
  const files = Array.from({ length: 5 }, (_, i) => makeFile(`s${i}`, 1));
  assert.equal(isFileListSuspicious(files, makeState({ syncedFiles })), false);
});

test("isFileListSuspicious ignores the majority rule below four ledger entries", () => {
  const state = makeState({ syncedFiles: { s1: 1, s2: 1, s3: 1 } });
  assert.equal(isFileListSuspicious([makeFile("s1", 1)], state), false);
});

test("isFileListSuspicious flags four ledger entries with only one present", () => {
  const state = makeState({ syncedFiles: { s1: 1, s2: 1, s3: 1, s4: 1 } });
  assert.equal(isFileListSuspicious([makeFile("s1", 1)], state), true);
});

test("isFileListSuspicious accepts four ledger entries with two present", () => {
  const state = makeState({ syncedFiles: { s1: 1, s2: 1, s3: 1, s4: 1 } });
  const files = [makeFile("s1", 1), makeFile("s2", 1)];
  assert.equal(isFileListSuspicious(files, state), false);
});

test("isFileListSuspicious counts presence by file.name, ignoring file.id", () => {
  const syncedFiles = Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`s${i}`, 1]));
  const files = [
    { id: "s0", name: "unrelated", appProperties: { lastEditedTime: 1 } },
    { id: "s1", name: "also-unrelated", appProperties: { lastEditedTime: 1 } }
  ];
  assert.equal(isFileListSuspicious(files, makeState({ syncedFiles })), true);
});

// ---------------------------------------------------------------------------
// getLedgerAdoptions
// ---------------------------------------------------------------------------

test("adopts cloud files that have no ledger entry", () => {
  const files = [makeFile("s1", 1), makeFile("s2", 2)];
  const state = makeState({ syncedFiles: { s1: 1 } });
  assert.deepEqual(getLedgerAdoptions(files, state), [files[1]]);
});

test("adopts nothing when every cloud file is already in the ledger", () => {
  const files = [makeFile("s1", 1)];
  assert.deepEqual(getLedgerAdoptions(files, makeState({ syncedFiles: { s1: 1 } })), []);
});

test("adoption uses file.name even for Google/WebDAV provider handles", () => {
  const google = { id: "gdrive-handle", name: "s1", appProperties: { lastEditedTime: 1 } };
  const webdav = { id: "s2.json", name: "s2", appProperties: { lastEditedTime: 1 } };
  assert.deepEqual(getLedgerAdoptions([google, webdav], makeState()), [google, webdav]);
});

test("adoption ignores malformed file records", () => {
  const files = [{ id: "no-name" }, makeFile("s1", 1)];
  assert.deepEqual(getLedgerAdoptions(files, makeState()), [makeFile("s1", 1)]);
});

// ---------------------------------------------------------------------------
// getQueueCleanup
// ---------------------------------------------------------------------------

test("retains queue entries whose id still exists in the cloud", () => {
  const result = getQueueCleanup([makeFile("s1", 1)], [], makeState({ removedQueue: ["s1"] }));
  assert.deepEqual(result, ["s1"]);
});

test("retains queue entries whose id still exists locally", () => {
  const result = getQueueCleanup([], [makeSession("s1", 1)], makeState({ removedQueue: ["s1"] }));
  assert.deepEqual(result, ["s1"]);
});

test("drops a queue entry that exists neither in the cloud nor locally", () => {
  const result = getQueueCleanup([], [], makeState({ removedQueue: ["s1"] }));
  assert.deepEqual(result, []);
});

test("cleans a mixed queue, keeping only reachable ids", () => {
  const files = [makeFile("in-cloud", 1)];
  const sessions = [makeSession("still-local", 1)];
  const state = makeState({ removedQueue: ["in-cloud", "still-local", "gone"] });
  assert.deepEqual(getQueueCleanup(files, sessions, state), ["in-cloud", "still-local"]);
});

test("handles an empty queue", () => {
  assert.deepEqual(getQueueCleanup([], [], makeState()), []);
});
