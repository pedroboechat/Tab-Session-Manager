import test from "node:test";
import assert from "node:assert/strict";

import { getCloudSyncButtonPresentation } from "../../src/common/cloudSyncButtonPresentation.js";

test("sign in required wins over error and needsSync", () => {
  assert.deepEqual(getCloudSyncButtonPresentation({ status: "signInRequired", needsSync: true }), {
    titleKey: "signInRequiredLabel",
    showBadge: true,
    isError: true
  });
});

test("error wins over needsSync and uses the error badge", () => {
  assert.deepEqual(getCloudSyncButtonPresentation({ status: "error", needsSync: true }), {
    titleKey: "cloudSyncErrorLabel",
    showBadge: true,
    isError: true
  });
});

test("in-progress statuses win over needsSync", () => {
  for (const status of ["pending", "download", "upload", "delete"]) {
    assert.deepEqual(getCloudSyncButtonPresentation({ status, needsSync: true }), {
      titleKey: "cloudSyncInProgressLabel",
      showBadge: true,
      isError: false
    });
  }
});

test("needsSync is used when there is no error", () => {
  assert.deepEqual(getCloudSyncButtonPresentation({ status: "complete", needsSync: true }), {
    titleKey: "cloudSyncNeedsSyncLabel",
    showBadge: true,
    isError: false
  });
  assert.deepEqual(getCloudSyncButtonPresentation({ status: "none", needsSync: true }), {
    titleKey: "cloudSyncNeedsSyncLabel",
    showBadge: true,
    isError: false
  });
});

test("falls back to the default cloud sync label", () => {
  assert.deepEqual(getCloudSyncButtonPresentation({ status: "complete", needsSync: false }), {
    titleKey: "cloudSyncLabel",
    showBadge: false,
    isError: false
  });
  assert.deepEqual(getCloudSyncButtonPresentation(), {
    titleKey: "cloudSyncLabel",
    showBadge: false,
    isError: false
  });
});
