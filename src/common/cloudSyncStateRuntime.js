/**
 * Runtime one-time migration of legacy global cloud-sync settings into the
 * per-provider `cloudSyncState` setting.
 *
 * This module is pure and fully injectable so the migration can be regression
 * tested without a browser. `src/background/cloudSyncState.js` binds it to the
 * real settings store.
 *
 * Contract:
 * - If `cloudSyncState` already contains any key, it is left untouched and no
 *   legacy key is deleted. This makes repeated calls a no-op.
 * - Otherwise the legacy `lastSyncTime`/`removedQueue` keys are read together
 *   with the provider/identity settings and normalized by `migrateLegacyState`.
 * - The migrated state is persisted first; only then are the legacy keys
 *   deleted, so an interrupted migration never loses the timestamp/queue.
 */
import { migrateLegacyState } from "./cloudSyncStateModel.js";

const isPlainObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * @param {unknown} state
 * @returns {boolean} true when the stored state already has at least one key
 */
export const hasCloudSyncState = state => isPlainObject(state) && Object.keys(state).length > 0;

const assertHelpers = ({ getSetting, setSetting, deleteSettings }) => {
  if (typeof getSetting !== "function") {
    throw new TypeError("migrateLegacyCloudSyncState() requires a getSetting function");
  }
  if (typeof setSetting !== "function") {
    throw new TypeError("migrateLegacyCloudSyncState() requires a setSetting function");
  }
  if (typeof deleteSettings !== "function") {
    throw new TypeError("migrateLegacyCloudSyncState() requires a deleteSettings function");
  }
};

/**
 * @typedef {Object} RuntimeMigrationDeps
 * @property {(id: string) => any} getSetting
 * @property {(id: string, value: any) => Promise<unknown>|unknown} setSetting
 * @property {(ids: string[]) => Promise<unknown>|unknown} deleteSettings
 */

/**
 * Migrate legacy cloud-sync settings into `cloudSyncState` exactly once.
 *
 * @param {RuntimeMigrationDeps} deps
 * @returns {Promise<{migrated: boolean, state: Object}>}
 */
export const migrateLegacyCloudSyncState = async ({
  getSetting,
  setSetting,
  deleteSettings
} = {}) => {
  assertHelpers({ getSetting, setSetting, deleteSettings });

  const existing = getSetting("cloudSyncState");
  if (hasCloudSyncState(existing)) {
    return { migrated: false, state: existing };
  }

  const migrated = migrateLegacyState({
    legacyLastSyncTime: getSetting("lastSyncTime"),
    legacyRemovedQueue: getSetting("removedQueue"),
    cloudProvider: getSetting("cloudProvider"),
    signedInEmail: getSetting("signedInEmail"),
    webdavSignedIn: getSetting("webdavSignedIn"),
    webdavServerUrl: getSetting("webdavServerUrl"),
    webdavUsername: getSetting("webdavUsername")
  });

  await setSetting("cloudSyncState", migrated);
  // Persisted state is authoritative now; the legacy keys can be dropped.
  await deleteSettings(["lastSyncTime", "removedQueue"]);

  return { migrated: true, state: migrated };
};
