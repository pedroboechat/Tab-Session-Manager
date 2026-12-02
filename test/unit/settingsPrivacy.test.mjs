import test from "node:test";
import assert from "node:assert/strict";

import {
  EXPORT_EXCLUDED_SETTING_IDS,
  REDACTED_SETTING_VALUE,
  SECRET_SETTING_IDS,
  redactSettingValue,
  sanitizeSettingsForExport
} from "../../src/common/settingsPrivacy.js";

test("secret settings are redacted in logs", () => {
  assert.deepEqual(SECRET_SETTING_IDS, [
    "webdavPassword",
    "accessToken",
    "refreshToken"
  ]);

  for (const secretId of SECRET_SETTING_IDS) {
    assert.equal(redactSettingValue(secretId, "super-secret-value"), REDACTED_SETTING_VALUE);
  }
  assert.equal(redactSettingValue("signedInEmail", "user@example.com"), "user@example.com");
  assert.equal(redactSettingValue("webdavUsername", "user"), "user");
});

test("export excludes sync state and credentials", () => {
  const settings = {
    enabledCloudSync: true,
    cloudSyncState: { google_drive: { syncedFiles: { secretId: 1 } } },
    webdavPassword: "super-secret-value",
    accessToken: "access-token-value",
    refreshToken: "refresh-token-value",
    webdavUsername: "user",
    signedInEmail: "user@example.com"
  };

  const exported = sanitizeSettingsForExport(settings);

  for (const excludedId of EXPORT_EXCLUDED_SETTING_IDS) {
    assert.equal(Object.prototype.hasOwnProperty.call(exported, excludedId), false);
  }
  assert.equal(exported.enabledCloudSync, true);
  assert.equal(exported.webdavUsername, "user");
  assert.equal(exported.signedInEmail, "user@example.com");

  const serialized = JSON.stringify(exported);
  assert.equal(serialized.includes("super-secret-value"), false);
  assert.equal(serialized.includes("access-token-value"), false);
  assert.equal(serialized.includes("refresh-token-value"), false);
  assert.equal(serialized.includes("syncedFiles"), false);
});

test("export sanitizing does not mutate the input settings", () => {
  const settings = {
    cloudSyncState: { google_drive: {} },
    webdavPassword: "super-secret-value",
    enabledCloudSync: true
  };
  const snapshot = JSON.parse(JSON.stringify(settings));

  sanitizeSettingsForExport(settings);

  assert.deepEqual(settings, snapshot);
});

test("invalid export input becomes an empty object", () => {
  assert.deepEqual(sanitizeSettingsForExport(null), {});
  assert.deepEqual(sanitizeSettingsForExport(undefined), {});
  assert.deepEqual(sanitizeSettingsForExport([]), {});
});
