export const REDACTED_SETTING_VALUE = "***";

export const SECRET_SETTING_IDS = Object.freeze([
  "webdavPassword",
  "accessToken",
  "refreshToken"
]);

export const EXPORT_EXCLUDED_SETTING_IDS = Object.freeze([
  "cloudSyncState",
  "webdavPassword",
  "accessToken",
  "refreshToken"
]);

const secretSettingIds = new Set(SECRET_SETTING_IDS);
const exportExcludedSettingIds = new Set(EXPORT_EXCLUDED_SETTING_IDS);

export const redactSettingValue = (id, value) =>
  secretSettingIds.has(id) ? REDACTED_SETTING_VALUE : value;

/**
 * Copy settings for export while dropping sync bookkeeping and credentials.
 */
export const sanitizeSettingsForExport = settings => {
  if (settings === null || typeof settings !== "object" || Array.isArray(settings)) {
    return {};
  }

  const exportableSettings = {};
  for (const [id, value] of Object.entries(settings)) {
    if (!exportExcludedSettingIds.has(id)) exportableSettings[id] = value;
  }
  return exportableSettings;
};
