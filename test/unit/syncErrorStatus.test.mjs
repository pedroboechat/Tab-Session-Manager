import { test } from "node:test";
import assert from "node:assert/strict";

import { isSyncAuthError, classifySyncError } from "../../src/common/syncErrorStatus.js";

test("auth errors map to signInRequired and a badge", () => {
  for (const error of [
    { code: "unauthorized" },
    { reason: "unauthorized" },
    { status: 401 },
    { status: 403 },
    { message: "token expired" },
    new Error("signin required")
  ]) {
    assert.equal(isSyncAuthError(error), true, JSON.stringify(error));
    assert.deepEqual(classifySyncError(error), {
      status: "signInRequired",
      requiresSignIn: true,
      showBadge: true
    });
  }
});

test("non-auth errors map to the generic error badge", () => {
  for (const error of [
    { code: "server_error" },
    { reason: "request_failed" },
    { status: 500 },
    new Error("upload failed")
  ]) {
    assert.equal(isSyncAuthError(error), false, JSON.stringify(error));
    assert.deepEqual(classifySyncError(error), {
      status: "error",
      requiresSignIn: false,
      showBadge: true
    });
  }
});

test("empty or missing errors are treated as generic failures", () => {
  assert.equal(isSyncAuthError(undefined), false);
  assert.equal(isSyncAuthError(null), false);
  assert.equal(classifySyncError(undefined).status, "error");
});
