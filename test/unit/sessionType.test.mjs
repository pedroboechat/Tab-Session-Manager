import { test } from "node:test";
import assert from "node:assert/strict";

import {
  getSessionType,
  isSessionTypeEnabled,
  isSessionIncludedInSync
} from "../../src/common/sessionType.js";

const session = tags => ({ id: "s1", tag: tags });

test("getSessionType classifies each known tag", () => {
  assert.equal(getSessionType(session(["regular"])), "regular");
  assert.equal(getSessionType(session(["winClose"])), "winClose");
  assert.equal(getSessionType(session(["browserExit"])), "browserExit");
  assert.equal(getSessionType(session([])), "userSaved");
  assert.equal(getSessionType(session(["myCustomTag"])), "userSaved");
});

test("getSessionType treats temp as its own type and gives it precedence", () => {
  assert.equal(getSessionType(session(["temp"])), "temp");
  assert.equal(getSessionType(session(["browserExit", "temp"])), "temp");
  assert.equal(getSessionType(session(["regular", "temp"])), "temp");
});

test("getSessionType tolerates missing or malformed tag arrays", () => {
  assert.equal(getSessionType({ id: "s1" }), "userSaved");
  assert.equal(getSessionType({ id: "s1", tag: null }), "userSaved");
  assert.equal(getSessionType({ id: "s1", tag: "regular" }), "userSaved");
  assert.equal(getSessionType(null), "userSaved");
  assert.equal(getSessionType(undefined), "userSaved");
});

test("isSessionTypeEnabled maps each type to its setting and defaults to enabled", () => {
  assert.equal(isSessionTypeEnabled("regular", { syncRegularSessions: true }), true);
  assert.equal(isSessionTypeEnabled("regular", { syncRegularSessions: false }), false);
  assert.equal(isSessionTypeEnabled("regular", {}), true);

  assert.equal(isSessionTypeEnabled("winClose", { syncWinCloseSessions: false }), false);
  assert.equal(isSessionTypeEnabled("browserExit", { syncBrowserExitSessions: false }), false);
  assert.equal(isSessionTypeEnabled("userSaved", { syncUserSavedSessions: false }), false);

  assert.equal(isSessionTypeEnabled("winClose", {}), true);
  assert.equal(isSessionTypeEnabled("browserExit", {}), true);
  assert.equal(isSessionTypeEnabled("userSaved", {}), true);
});

test("isSessionTypeEnabled always disables temp sessions", () => {
  assert.equal(isSessionTypeEnabled("temp", {}), false);
  assert.equal(isSessionTypeEnabled("temp", { syncBrowserExitSessions: true }), false);
});

test("isSessionTypeEnabled treats unknown types as enabled by default", () => {
  assert.equal(isSessionTypeEnabled("mystery", {}), true);
  assert.equal(isSessionTypeEnabled("mystery", { syncRegularSessions: false }), true);
});

test("isSessionIncludedInSync combines classification and settings", () => {
  assert.equal(isSessionIncludedInSync(session(["regular"]), { syncRegularSessions: true }), true);
  assert.equal(
    isSessionIncludedInSync(session(["regular"]), { syncRegularSessions: false }),
    false
  );
  assert.equal(
    isSessionIncludedInSync(session(["winClose"]), { syncWinCloseSessions: false }),
    false
  );
  assert.equal(
    isSessionIncludedInSync(session(["browserExit"]), { syncBrowserExitSessions: false }),
    false
  );
  assert.equal(isSessionIncludedInSync(session([]), { syncUserSavedSessions: false }), false);
  assert.equal(isSessionIncludedInSync(session([]), {}), true);
});

test("isSessionIncludedInSync never includes temp sessions", () => {
  assert.equal(isSessionIncludedInSync(session(["temp"]), {}), false);
  assert.equal(
    isSessionIncludedInSync(session(["browserExit", "temp"]), { syncBrowserExitSessions: true }),
    false
  );
});
