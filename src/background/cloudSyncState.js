/**
 * Settings adapter for the per-provider cloud-sync state.
 *
 * This is the only browser-bound part of the state model. It reads and writes
 * the `cloudSyncState` setting and always deep-copies so callers can never
 * mutate the live stored object. Pure reducers live in
 * `src/common/cloudSyncStateModel.js`.
 */
import { getSettings, setSettings } from "../settings/settings.js";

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

export const getCloudSyncState = loadCloudSyncState;
export const setCloudSyncState = saveCloudSyncState;
