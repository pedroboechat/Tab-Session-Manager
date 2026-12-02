import test from "node:test";
import assert from "node:assert/strict";

import {
  AUTO_SAVE_SYNC_SETTING_IDS,
  LEGACY_AUTO_SAVE_SYNC_SETTING_ID,
  migrateSettingsObject
} from "../../src/common/settingsMigration.js";

test("legacy includesAutoSaveToSync=false disables the three auto-save types", () => {
  const legacySettings = {
    [LEGACY_AUTO_SAVE_SYNC_SETTING_ID]: false,
    syncUserSavedSessions: true,
    syncRegularSessions: true,
    syncWinCloseSessions: true,
    syncBrowserExitSessions: true,
    enabledAutoSync: true
  };

  const migrated = migrateSettingsObject(legacySettings);

  assert.equal(
    Object.prototype.hasOwnProperty.call(migrated, LEGACY_AUTO_SAVE_SYNC_SETTING_ID),
    false
  );
  for (const settingId of AUTO_SAVE_SYNC_SETTING_IDS) {
    assert.equal(migrated[settingId], false);
  }
  assert.equal(migrated.syncUserSavedSessions, true);
  assert.equal(migrated.enabledAutoSync, true);
});

test("legacy key is deleted without changing values when it was not false", () => {
  const trueSettings = {
    [LEGACY_AUTO_SAVE_SYNC_SETTING_ID]: true,
    syncRegularSessions: false
  };

  const migrated = migrateSettingsObject(trueSettings);

  assert.deepEqual(migrated, { syncRegularSessions: false });
  assert.equal(
    Object.prototype.hasOwnProperty.call(
      migrateSettingsObject({ [LEGACY_AUTO_SAVE_SYNC_SETTING_ID]: true }),
      LEGACY_AUTO_SAVE_SYNC_SETTING_ID
    ),
    false
  );
});

test("migration does not mutate its input", () => {
  const legacySettings = {
    [LEGACY_AUTO_SAVE_SYNC_SETTING_ID]: false,
    syncRegularSessions: true
  };
  const snapshot = JSON.parse(JSON.stringify(legacySettings));

  migrateSettingsObject(legacySettings);

  assert.deepEqual(legacySettings, snapshot);
});

test("migration is idempotent", () => {
  const legacySettings = {
    [LEGACY_AUTO_SAVE_SYNC_SETTING_ID]: false,
    syncUserSavedSessions: true,
    syncRegularSessions: true,
    syncWinCloseSessions: true,
    syncBrowserExitSessions: true
  };

  const once = migrateSettingsObject(legacySettings);
  const twice = migrateSettingsObject(once);

  assert.deepEqual(twice, once);
  assert.equal(
    Object.prototype.hasOwnProperty.call(twice, LEGACY_AUTO_SAVE_SYNC_SETTING_ID),
    false
  );
});

test("partially migrated settings stay stable", () => {
  const partiallyMigrated = {
    syncRegularSessions: false,
    syncWinCloseSessions: false,
    syncBrowserExitSessions: false
  };

  const once = migrateSettingsObject(partiallyMigrated);
  const twice = migrateSettingsObject(once);

  assert.deepEqual(once, partiallyMigrated);
  assert.deepEqual(twice, once);
});

test("non-object settings migrate to an empty object", () => {
  assert.deepEqual(migrateSettingsObject(null), {});
  assert.deepEqual(migrateSettingsObject(undefined), {});
  assert.deepEqual(migrateSettingsObject("settings"), {});
  assert.deepEqual(migrateSettingsObject([]), {});
});
