/**
 * Pure "does the active provider need a sync?" decision.
 *
 * Consumers (popup/header) pass a settings snapshot and the active provider's
 * per-provider state so they never import background modules or read legacy
 * global `lastSyncTime`/`removedQueue` settings. A session needs syncing when:
 * - its id has no ledger entry (new local session), or
 * - it was edited after the last successful sync recorded in the ledger, or
 * - the provider has a pending remote deletion in `removedQueue`.
 *
 * Session-type settings are applied through the shared session-type helper, so
 * disabling a type also removes it from the needs-sync indicator.
 */
import { getProviderState } from "./cloudSyncStateModel.js";
import { resolveActiveProvider, resolveProviderSignIn } from "./providerMeta.js";
import { isSessionIncludedInSync } from "./sessionType.js";

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

const getSyncedFiles = providerState =>
  providerState && providerState.syncedFiles && typeof providerState.syncedFiles === "object"
    ? providerState.syncedFiles
    : {};

const getRemovedQueue = providerState =>
  providerState && Array.isArray(providerState.removedQueue) ? providerState.removedQueue : [];

/**
 * Read the active provider's state from a plain settings snapshot.
 * @param {Object} settings
 * @returns {Object} ProviderSyncState
 */
export const getActiveProviderSyncState = (settings = {}) =>
  getProviderState(settings.cloudSyncState, resolveActiveProvider(settings.cloudProvider));

/**
 * @param {Object[]} sessions
 * @param {Object} providerState per-provider state for the active provider
 * @param {Object} settings settings snapshot
 * @returns {boolean}
 */
export const getNeedsSync = (sessions, providerState, settings = {}) => {
  const provider = resolveActiveProvider(settings.cloudProvider);
  if (!resolveProviderSignIn(provider, settings)) return false;

  if (getRemovedQueue(providerState).length > 0) return true;
  if (!Array.isArray(sessions)) return false;

  const syncedFiles = getSyncedFiles(providerState);

  return sessions.some(session => {
    if (!session || typeof session.id !== "string" || session.id === "") return false;
    if (!isSessionIncludedInSync(session, settings)) return false;
    if (!hasOwn(syncedFiles, session.id)) return true;

    const syncedAt = syncedFiles[session.id];
    return typeof syncedAt !== "number" || session.lastEditedTime > syncedAt;
  });
};
