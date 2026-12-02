/**
 * Settings adapter for the per-provider cloud-sync state.
 *
 * This is the only browser-bound part of the state model. It reads and writes
 * the `cloudSyncState` setting and always deep-copies so callers can never
 * mutate the live stored object. Pure reducers live in
 * `src/common/cloudSyncStateModel.js`.
 *
 * `ensureCloudSyncState` is the runtime seam that performs the one-time legacy
 * migration before the first sync or sign-in reads the state.
 */
import { getSettings, setSettings, updateSettings, removeSettings } from "../settings/settings.js";
import { migrateLegacyCloudSyncState } from "../common/cloudSyncStateRuntime.js";
import { getProviderState, mergeProviderStateWrite } from "../common/cloudSyncStateModel.js";

const SETTINGS_KEY = "cloudSyncState";

const deepCopy = value => {
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
};

/**
 * @returns {Object} the stored per-provider state, or an empty object
 */
export const loadCloudSyncState = () => {
  const stored = getSettings(SETTINGS_KEY);
  if (stored === null || typeof stored !== "object" || Array.isArray(stored)) return {};
  return deepCopy(stored);
};

/**
 * Persist per-provider state as a deep copy.
 * @param {Object} state
 * @returns {Promise<void>}
 */
export const saveCloudSyncState = async state => {
  const value = state === null || typeof state !== "object" || Array.isArray(state) ? {} : state;
  await setSettings(SETTINGS_KEY, deepCopy(value));
};

/**
 * Load state, first migrating legacy global sync settings exactly once.
 * Existing per-provider state is never overwritten.
 * @returns {Promise<Object>}
 */
export const ensureCloudSyncState = async () => {
  await migrateLegacyCloudSyncState({
    getSetting: getSettings,
    setSetting: setSettings,
    deleteSettings: removeSettings
  });
  return loadCloudSyncState();
};

/**
 * Atomically read-modify-write the whole state under the settings write queue.
 * The updater observes the latest persisted snapshot.
 * @param {(state: Object) => Object|Promise<Object>} updater
 * @returns {Promise<Object>} the persisted state
 */
export const updateCloudSyncState = async updater => {
  let result;
  await updateSettings(SETTINGS_KEY, async current => {
    const base =
      current === null || typeof current !== "object" || Array.isArray(current) ? {} : current;
    result = await updater(deepCopy(base));
    return result;
  });
  return result;
};

/**
 * Persist a sync pass's provider patch without losing concurrent queue pushes.
 * @param {Object} state all-provider state computed by the sync pass
 * @param {{provider: string, baselineQueue?: string[], deletedQueueIds?: string[]}} meta
 * @returns {Promise<void>}
 */
export const mergeCloudSyncState = async (state, meta) => {
  const provider = meta && typeof meta.provider === "string" ? meta.provider : null;
  if (provider === null) {
    await saveCloudSyncState(state);
    return;
  }
  await updateCloudSyncState(latest => {
    const patch = getProviderState(state, provider);
    return mergeProviderStateWrite(latest, provider, patch, meta);
  });
};

export const getCloudSyncState = loadCloudSyncState;
export const setCloudSyncState = saveCloudSyncState;
