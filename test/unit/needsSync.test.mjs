import { test } from "node:test";
import assert from "node:assert/strict";

import { getActiveProviderSyncState, getNeedsSync } from "../../src/common/needsSync.js";

const googleSettings = (overrides = {}) => ({
  cloudProvider: "google_drive",
  signedInEmail: "user@example.com",
  webdavSignedIn: false,
  webdavServerUrl: "",
  ...overrides
});

const webdavSettings = (overrides = {}) => ({
  cloudProvider: "webdav",
  signedInEmail: "",
  webdavSignedIn: true,
  webdavServerUrl: "https://dav.example.com/",
  ...overrides
});

const makeProviderState = (overrides = {}) => ({
  identity: "identity",
  lastSuccessfulListAt: 10,
  syncedFiles: {},
  removedQueue: [],
  hasCompletedInitialSync: true,
  ...overrides
});

const userSaved = (id, lastEditedTime) => ({ id, lastEditedTime, tag: [] });
const regular = (id, lastEditedTime) => ({ id, lastEditedTime, tag: ["regular"] });
const temp = (id, lastEditedTime) => ({ id, lastEditedTime, tag: ["temp"] });

test("no sync is needed when the active provider is not signed in", () => {
  const settings = googleSettings({ signedInEmail: "", webdavSignedIn: true });
  const state = makeProviderState({
    removedQueue: ["gone"],
    syncedFiles: { a: 1 }
  });

  assert.equal(getNeedsSync([userSaved("a", 100)], state, settings), false);
});

test("another provider being signed in does not make the active provider need sync", () => {
  assert.equal(
    getNeedsSync([userSaved("a", 100)], makeProviderState(), googleSettings({ signedInEmail: "" })),
    false
  );
  assert.equal(
    getNeedsSync(
      [userSaved("a", 100)],
      makeProviderState(),
      webdavSettings({ webdavSignedIn: false })
    ),
    false
  );
});

test("a new local session with no ledger entry needs sync", () => {
  assert.equal(getNeedsSync([userSaved("new", 100)], makeProviderState(), googleSettings()), true);
});

test("a synced and unedited session does not need sync", () => {
  const state = makeProviderState({ syncedFiles: { a: 100 } });
  assert.equal(getNeedsSync([userSaved("a", 100)], state, googleSettings()), false);
});

test("a session edited after the ledger timestamp needs sync", () => {
  const state = makeProviderState({ syncedFiles: { a: 100 } });
  assert.equal(getNeedsSync([userSaved("a", 101)], state, googleSettings()), true);
});

test("a pending removedQueue entry needs sync", () => {
  const state = makeProviderState({ removedQueue: ["deleted"] });
  assert.equal(getNeedsSync([], state, googleSettings()), true);
});

test("temp sessions are never counted", () => {
  const state = makeProviderState({ syncedFiles: { a: 100 } });
  assert.equal(getNeedsSync([temp("a", 200)], state, googleSettings()), false);
});

test("granular session-type settings exclude disabled types", () => {
  const sessions = [
    regular("regular", 100),
    { id: "winClose", lastEditedTime: 100, tag: ["winClose"] },
    { id: "browserExit", lastEditedTime: 100, tag: ["browserExit"] },
    userSaved("userSaved", 100)
  ];

  assert.equal(getNeedsSync(sessions, makeProviderState(), googleSettings()), true);
  assert.equal(
    getNeedsSync(
      [userSaved("userSaved", 100)],
      makeProviderState(),
      googleSettings({ syncUserSavedSessions: false })
    ),
    false
  );
  assert.equal(
    getNeedsSync(
      [regular("regular", 100)],
      makeProviderState(),
      googleSettings({ syncRegularSessions: false })
    ),
    false
  );
  assert.equal(
    getNeedsSync(
      [{ id: "winClose", lastEditedTime: 100, tag: ["winClose"] }],
      makeProviderState(),
      googleSettings({ syncWinCloseSessions: false })
    ),
    false
  );
  assert.equal(
    getNeedsSync(
      [{ id: "browserExit", lastEditedTime: 100, tag: ["browserExit"] }],
      makeProviderState(),
      googleSettings({ syncBrowserExitSessions: false })
    ),
    false
  );
});

test("the active provider ledger is used instead of the other provider's state", () => {
  const googleState = makeProviderState({ syncedFiles: { a: 100 } });
  const webdavState = makeProviderState({ syncedFiles: {} });

  assert.equal(getNeedsSync([userSaved("a", 100)], googleState, googleSettings()), false);
  assert.equal(getNeedsSync([userSaved("a", 100)], webdavState, webdavSettings()), true);
});

test("getActiveProviderSyncState selects the configured provider", () => {
  const settings = webdavSettings({
    cloudSyncState: {
      google_drive: makeProviderState({ syncedFiles: { google: 1 } }),
      webdav: makeProviderState({ syncedFiles: { webdav: 2 } })
    }
  });

  assert.deepEqual(getActiveProviderSyncState(settings), {
    identity: "identity",
    lastSuccessfulListAt: 10,
    syncedFiles: { webdav: 2 },
    removedQueue: [],
    hasCompletedInitialSync: true
  });
});

test("missing or malformed state and sessions are handled safely", () => {
  assert.equal(getNeedsSync(undefined, undefined, googleSettings()), false);
  assert.equal(getNeedsSync([null, {}, userSaved("", 100)], {}, googleSettings()), false);
  assert.equal(getNeedsSync([userSaved("a", 100)], {}, googleSettings()), true);
});
