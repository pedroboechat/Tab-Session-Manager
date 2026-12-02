export const LEGACY_AUTO_SAVE_SYNC_SETTING_ID = "includesAutoSaveToSync";

export const AUTO_SAVE_SYNC_SETTING_IDS = Object.freeze([
  "syncRegularSessions",
  "syncWinCloseSessions",
  "syncBrowserExitSessions"
]);

const isPlainSettingsObject = settings =>
  settings !== null && typeof settings === "object" && !Array.isArray(settings);

/**
 * Pure settings migration. Returns a new object and never mutates the input.
 *
 * Legacy installs had a single `includesAutoSaveToSync` opt-in. When it was
 * off, the three automatic session types must stay out of sync; when it was
 * on, the granular settings keep their defaults.
 */
export const migrateSettingsObject = currentSettings => {
  if (!isPlainSettingsObject(currentSettings)) return {};

  const {
    [LEGACY_AUTO_SAVE_SYNC_SETTING_ID]: legacyAutoSaveToSync,
    ...migratedSettings
  } = currentSettings;

  if (legacyAutoSaveToSync === false) {
    for (const settingId of AUTO_SAVE_SYNC_SETTING_IDS) {
      migratedSettings[settingId] = false;
    }
  }

  return migratedSettings;
};
