import { getSessionType, isSessionTypeEnabled, isSessionIncludedInSync } from "./sessionType.js";

/**
 * Canonical identity contract
 * ---------------------------
 * Every provider exposes cloud files in the same shape:
 *
 * @typedef {Object} CloudFile
 * @property {string} name  Session id. This is the ONLY field matched against
 *                          `session.id` (`file.name === session.id`).
 * @property {string} id    Provider handle (Google Drive file id, WebDAV actual
 *                          filename). Used only for upload/download/delete.
 * @property {{ lastEditedTime?: number, tag?: string[] }} [appProperties]
 *
 * A provider list call returns the typed list contract:
 *
 * @typedef {Object} SessionListResult
 * @property {boolean} ok
 * @property {boolean} complete
 * @property {CloudFile[]} files
 * @property {string} [reason]
 *
 * Per-provider sync state (see `cloudSyncStateModel.js`):
 *
 * @typedef {Object} ProviderSyncState
 * @property {string|null} identity
 * @property {number} lastSuccessfulListAt
 * @property {Record<string, number>} syncedFiles  sessionId -> lastEditedTime
 * @property {string[]} removedQueue
 * @property {boolean} hasCompletedInitialSync
 *
 * NOTE: `isFileListSuspicious` is a heuristic. A structurally complete but
 * silently partial server response cannot be detected here; deletion stays
 * opt-in and the residual risk is documented for users.
 */

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

const getSyncedFiles = state => (state && state.syncedFiles) || {};

const getRemovedQueue = state =>
  state && Array.isArray(state.removedQueue) ? state.removedQueue : [];

/**
 * Filter out malformed / non-TSM list records. A valid cloud record needs a
 * non-empty string session id in `name`.
 * @param {CloudFile[]} files
 * @returns {CloudFile[]}
 */
const getUsableFiles = files => {
  if (!Array.isArray(files)) return [];
  return files.filter(file => file && typeof file.name === "string" && file.name !== "");
};

const getLocalSessionIds = sessions => {
  if (!Array.isArray(sessions)) return new Set();
  return new Set(
    sessions.map(session => session && session.id).filter(id => typeof id === "string" && id !== "")
  );
};

/**
 * Files queued for remote deletion: in `removedQueue` but no longer local.
 * This is the existing local-deletion -> cloud-deletion behavior and is NOT
 * gated by `syncRemoteDeletions`.
 *
 * @param {CloudFile[]} files
 * @param {Object[]} sessions
 * @param {string[]} removedQueue
 * @returns {CloudFile[]}
 */
export const getShouldRemoveFiles = (files, sessions, removedQueue) => {
  const queued = new Set(Array.isArray(removedQueue) ? removedQueue : []);
  const localIds = getLocalSessionIds(sessions);
  return getUsableFiles(files).filter(file => queued.has(file.name) && !localIds.has(file.name));
};

/**
 * Files to download: cloud files whose session type is enabled and that are
 * either absent locally or newer than the local session.
 *
 * @param {CloudFile[]} files
 * @param {Object[]} sessions
 * @param {Object} settings
 * @param {CloudFile[]} [shouldRemoveFiles] files already scheduled for deletion
 * @returns {CloudFile[]}
 */
export const getShouldDownloadFiles = (files, sessions, settings = {}, shouldRemoveFiles = []) => {
  const sessionsById = new Map();
  if (Array.isArray(sessions)) {
    for (const session of sessions) {
      if (session && typeof session.id === "string") sessionsById.set(session.id, session);
    }
  }
  const removeSet = new Set(Array.isArray(shouldRemoveFiles) ? shouldRemoveFiles : []);

  return getUsableFiles(files)
    .filter(file => {
      const tags = Array.isArray(file.appProperties?.tag) ? file.appProperties.tag : [];
      return isSessionTypeEnabled(getSessionType({ tag: tags }), settings);
    })
    .filter(file => !removeSet.has(file))
    .filter(file => {
      const localSession = sessionsById.get(file.name);
      if (!localSession) return true;
      const cloudEditedTime = file.appProperties?.lastEditedTime ?? 0;
      return cloudEditedTime > localSession.lastEditedTime;
    });
};

/**
 * Sessions to upload. Never uploads solely because the ledger is empty or a
 * global timestamp passed.
 *
 * @param {CloudFile[]} files
 * @param {Object[]} sessions
 * @param {ProviderSyncState} state
 * @param {Object} settings
 * @returns {Object[]}
 */
export const getShouldUploadSessions = (files, sessions, state = {}, settings = {}) => {
  if (!Array.isArray(sessions)) return [];

  const filesByName = new Map();
  for (const file of getUsableFiles(files)) filesByName.set(file.name, file);

  const syncedFiles = getSyncedFiles(state);

  return sessions.filter(session => {
    if (!session || typeof session.id !== "string" || session.id === "") return false;
    if (!isSessionIncludedInSync(session, settings)) return false;

    const cloudFile = filesByName.get(session.id);
    const hasLedgerEntry = hasOwn(syncedFiles, session.id);
    const localEditedTime = session.lastEditedTime;

    if (!cloudFile) {
      if (!hasLedgerEntry) return true; // new local session
      // Missing from cloud but known to the ledger: only re-upload when the
      // local copy was edited after the last successful sync. Otherwise this
      // is a remote deletion and must NOT be re-created.
      return localEditedTime > syncedFiles[session.id];
    }

    if (!hasLedgerEntry) return false; // adopt the existing cloud file

    const cloudEditedTime = cloudFile.appProperties?.lastEditedTime ?? 0;
    return localEditedTime > syncedFiles[session.id] && localEditedTime > cloudEditedTime;
  });
};

/**
 * Sessions to delete locally after a remote deletion. Opt-in and conservative.
 *
 * @param {CloudFile[]} files
 * @param {Object[]} sessions
 * @param {ProviderSyncState} state
 * @param {Object} settings
 * @returns {Object[]}
 */
export const getShouldDeleteSessions = (files, sessions, state = {}, settings = {}) => {
  if (!Array.isArray(sessions)) return [];
  if (!state || !state.hasCompletedInitialSync) return [];
  if (!settings.syncRemoteDeletions) return [];

  const usableFiles = getUsableFiles(files);
  const cloudIds = new Set(usableFiles.map(file => file.name));
  const removed = new Set(getRemovedQueue(state));
  const syncedFiles = getSyncedFiles(state);

  return sessions.filter(session => {
    if (!session || typeof session.id !== "string" || session.id === "") return false;
    if (!isSessionIncludedInSync(session, settings)) return false;
    if (!hasOwn(syncedFiles, session.id)) return false;
    if (session.lastEditedTime > syncedFiles[session.id]) return false;
    if (cloudIds.has(session.id)) return false;
    if (removed.has(session.id)) return false;
    return true;
  });
};

/**
 * Heuristic guard against trusting an empty or suddenly truncated cloud list.
 * Returns true when the caller must abort without deleting or advancing state.
 *
 * When the user opts into `syncRemoteDeletions`, an explicitly complete
 * listing is authoritative: an empty or majority-shrunken list is treated as
 * real remote deletions, not as a server fault. The incomplete/failed/malformed
 * checks stay in the engine and still abort regardless of this toggle.
 *
 * @param {CloudFile[]} files
 * @param {ProviderSyncState} state
 * @param {Object} settings
 * @returns {boolean}
 */
export const isFileListSuspicious = (files, state = {}, settings = {}) => {
  if (settings && settings.syncRemoteDeletions === true) return false;
  if (!state || !state.hasCompletedInitialSync) return false;

  const ledgerIds = Object.keys(getSyncedFiles(state));
  if (ledgerIds.length === 0) return false;

  const usableFiles = getUsableFiles(files);
  if (usableFiles.length === 0) return true;

  if (ledgerIds.length >= 4) {
    const presentIds = new Set(usableFiles.map(file => file.name));
    const presentCount = ledgerIds.filter(id => presentIds.has(id)).length;
    if (presentCount < ledgerIds.length / 2) return true;
  }

  return false;
};

/**
 * Cloud files that have no ledger entry and should be adopted (marked synced)
 * instead of uploaded.
 *
 * @param {CloudFile[]} files
 * @param {ProviderSyncState} state
 * @returns {CloudFile[]}
 */
export const getLedgerAdoptions = (files, state = {}) => {
  const syncedFiles = getSyncedFiles(state);
  return getUsableFiles(files).filter(file => !hasOwn(syncedFiles, file.name));
};

/**
 * Remove stale `removedQueue` entries that exist neither in the cloud nor
 * locally, so a never-uploaded local deletion cannot pin `needsSync` forever.
 * Returns the retained queue.
 *
 * @param {CloudFile[]} files
 * @param {Object[]} sessions
 * @param {ProviderSyncState} state
 * @returns {string[]}
 */
export const getQueueCleanup = (files, sessions, state = {}) => {
  const cloudIds = new Set(getUsableFiles(files).map(file => file.name));
  const localIds = getLocalSessionIds(sessions);
  return getRemovedQueue(state).filter(id => cloudIds.has(id) || localIds.has(id));
};
