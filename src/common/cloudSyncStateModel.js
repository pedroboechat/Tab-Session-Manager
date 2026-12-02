/**
 * Pure per-provider cloud-sync state model.
 *
 * All state is keyed by provider (`google_drive`, `webdav`). Every exported
 * reducer is pure: it never mutates the default object, its inputs, or the
 * nested `syncedFiles`/`removedQueue` collections. Callers persist the returned
 * value through `src/background/cloudSyncState.js`.
 *
 * @typedef {Object} ProviderSyncState
 * @property {string|null} identity                 Google email or WebDAV "url|username"
 * @property {number} lastSuccessfulListAt
 * @property {Record<string, number>} syncedFiles   sessionId -> lastEditedTime
 * @property {string[]} removedQueue
 * @property {boolean} hasCompletedInitialSync
 */

const PROVIDER_GOOGLE = "google_drive";
const PROVIDER_WEBDAV = "webdav";

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

const deepFreeze = value => {
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
};

const createDefaultProviderState = () => ({
  identity: null,
  lastSuccessfulListAt: 0,
  syncedFiles: {},
  removedQueue: [],
  hasCompletedInitialSync: false
});

/** Immutable reference value. Never return it directly to callers. */
export const DEFAULT_PROVIDER_STATE = deepFreeze(createDefaultProviderState());

const normalizeIdentity = identity => {
  if (typeof identity !== "string" || identity === "") return null;
  return identity;
};

const cloneProviderState = state => {
  const source = isObject(state) ? state : {};
  return {
    identity: normalizeIdentity(source.identity),
    lastSuccessfulListAt:
      typeof source.lastSuccessfulListAt === "number" &&
      Number.isFinite(source.lastSuccessfulListAt)
        ? source.lastSuccessfulListAt
        : 0,
    syncedFiles: isObject(source.syncedFiles) ? { ...source.syncedFiles } : {},
    removedQueue: Array.isArray(source.removedQueue) ? [...source.removedQueue] : [],
    hasCompletedInitialSync: source.hasCompletedInitialSync === true
  };
};

const cloneAllState = allState => {
  if (!isObject(allState)) return {};
  const clone = {};
  for (const key of Object.keys(allState)) clone[key] = cloneProviderState(allState[key]);
  return clone;
};

/**
 * Read a provider's state, returning a fresh copy (or defaults).
 * @param {Object} allState
 * @param {string} provider
 * @returns {ProviderSyncState}
 */
export const getProviderState = (allState, provider) => {
  const state = isObject(allState) ? allState[provider] : undefined;
  return isObject(state) ? cloneProviderState(state) : createDefaultProviderState();
};

/**
 * Return a new all-provider state with `patch` applied to one provider.
 * `patch` may be an object or a function `(current) => next`.
 * @param {Object} allState
 * @param {string} provider
 * @param {Object|Function} patch
 * @returns {Object}
 */
export const withProviderState = (allState, provider, patch) => {
  const nextAllState = cloneAllState(allState);
  const current = isObject(nextAllState[provider])
    ? nextAllState[provider]
    : createDefaultProviderState();
  const patchValue = typeof patch === "function" ? patch(cloneProviderState(current)) : patch;

  const definedPatch = {};
  if (isObject(patchValue)) {
    for (const [key, value] of Object.entries(patchValue)) {
      if (value !== undefined) definedPatch[key] = value;
    }
  }

  nextAllState[provider] = cloneProviderState({ ...current, ...definedPatch });
  return nextAllState;
};

/**
 * Merge a sync pass's provider patch into the freshest persisted state.
 *
 * A sync pass computes its patch from the state it loaded at start. A locally
 * deleted session may be queued for remote deletion while the pass is running;
 * writing the stale patch wholesale would drop that queue entry and the file
 * could be re-downloaded. This merge runs under the settings write queue with
 * the latest state, keeps queue ids added during the pass (minus ids deleted
 * successfully this pass), preserves other providers, and then applies the
 * patch to its own provider.
 *
 * @param {Object} latestAllState freshest persisted all-provider state
 * @param {string} provider
 * @param {ProviderSyncState} patch provider state computed by the sync pass
 * @param {{baselineQueue?: string[], deletedQueueIds?: string[]}} [meta]
 * @returns {Object}
 */
export const mergeProviderStateWrite = (latestAllState, provider, patch, meta = {}) => {
  const baselineQueue = Array.isArray(meta.baselineQueue) ? meta.baselineQueue : [];
  const deletedQueueIds = Array.isArray(meta.deletedQueueIds) ? meta.deletedQueueIds : [];
  const baseline = new Set(baselineQueue);
  const deleted = new Set(deletedQueueIds);
  const latestProvider = getProviderState(latestAllState, provider);
  const patchProvider = getProviderState({ [provider]: patch }, provider);

  const mergedQueue = [...patchProvider.removedQueue];
  const merged = new Set(mergedQueue);
  for (const id of latestProvider.removedQueue) {
    if (baseline.has(id) || deleted.has(id) || merged.has(id)) continue;
    mergedQueue.push(id);
    merged.add(id);
  }

  return withProviderState(latestAllState, provider, {
    ...patchProvider,
    removedQueue: mergedQueue
  });
};

/**
 * Reset a provider's ledger/queue/flags only when its identity changes.
 * Same identity (including null === null) retains the current state.
 * @param {Object} allState
 * @param {string} provider
 * @param {string|null} identity
 * @returns {Object}
 */
export const ensureProviderIdentity = (allState, provider, identity) => {
  const nextAllState = cloneAllState(allState);
  const current = isObject(nextAllState[provider])
    ? nextAllState[provider]
    : createDefaultProviderState();
  const nextIdentity = normalizeIdentity(identity);

  if (current.identity === nextIdentity) {
    nextAllState[provider] = current;
    return nextAllState;
  }

  nextAllState[provider] = {
    ...createDefaultProviderState(),
    identity: nextIdentity
  };
  return nextAllState;
};

/**
 * Normalize a WebDAV server URL into a stable identity component.
 * Schemeless input becomes HTTPS; host and protocol are lowercased; a trailing
 * slash, query, and fragment are removed. Ports and paths are preserved.
 * @param {string} url
 * @returns {string}
 */
export const normalizeIdentityUrl = url => {
  if (typeof url !== "string") return "";
  const trimmed = url.trim();
  if (trimmed === "") return "";

  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  const withProtocol = hasScheme ? trimmed : `https://${trimmed}`;

  try {
    const parsed = new URL(withProtocol);
    const pathname = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${pathname}`;
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
};

const getGoogleIdentity = signedInEmail =>
  typeof signedInEmail === "string" && signedInEmail.trim() !== "" ? signedInEmail : null;

const getWebdavIdentity = (serverUrl, username) => {
  const normalizedUrl = normalizeIdentityUrl(serverUrl);
  const normalizedUsername = typeof username === "string" ? username : "";
  if (normalizedUrl === "" && normalizedUsername === "") return null;
  return `${normalizedUrl}|${normalizedUsername}`;
};

/**
 * One-time migration of the legacy global sync state into per-provider state.
 *
 * Legacy state moves to WebDAV only when the user selected WebDAV AND is signed
 * in to it; otherwise it moves to Google Drive. The other provider starts at
 * defaults. `hasCompletedInitialSync` is derived from the legacy timestamp so a
 * fresh migration of an already-synced account does not enable destructive
 * first-sync behavior.
 *
 * @param {Object} legacy
 * @param {number} [legacy.legacyLastSyncTime]
 * @param {string[]} [legacy.legacyRemovedQueue]
 * @param {string} [legacy.cloudProvider]
 * @param {string} [legacy.signedInEmail]
 * @param {boolean} [legacy.webdavSignedIn]
 * @param {string} [legacy.webdavServerUrl]
 * @param {string} [legacy.webdavUsername]
 * @returns {Object}
 */
export const migrateLegacyState = (legacy = {}) => {
  const {
    legacyLastSyncTime,
    legacyRemovedQueue,
    cloudProvider,
    signedInEmail,
    webdavSignedIn,
    webdavServerUrl,
    webdavUsername
  } = legacy;

  const lastSyncTime =
    typeof legacyLastSyncTime === "number" &&
    Number.isFinite(legacyLastSyncTime) &&
    legacyLastSyncTime > 0
      ? legacyLastSyncTime
      : 0;
  const removedQueue = Array.isArray(legacyRemovedQueue) ? [...legacyRemovedQueue] : [];

  const makeMigratedState = identity => ({
    identity,
    lastSuccessfulListAt: lastSyncTime,
    syncedFiles: {},
    removedQueue: [...removedQueue],
    hasCompletedInitialSync: lastSyncTime > 0
  });

  const migrateToWebdav = cloudProvider === PROVIDER_WEBDAV && webdavSignedIn === true;

  if (migrateToWebdav) {
    return {
      [PROVIDER_GOOGLE]: createDefaultProviderState(),
      [PROVIDER_WEBDAV]: makeMigratedState(getWebdavIdentity(webdavServerUrl, webdavUsername))
    };
  }

  return {
    [PROVIDER_GOOGLE]: makeMigratedState(getGoogleIdentity(signedInEmail)),
    [PROVIDER_WEBDAV]: createDefaultProviderState()
  };
};

/**
 * Record a successful local<->cloud sync for one session.
 * @param {ProviderSyncState} state
 * @param {string} id
 * @param {number} lastEditedTime
 * @returns {ProviderSyncState}
 */
export const markSynced = (state, id, lastEditedTime) => {
  const nextState = cloneProviderState(state);
  if (typeof id === "string" && id !== "") nextState.syncedFiles[id] = lastEditedTime;
  return nextState;
};

/**
 * Remove one session from the ledger (e.g. after a successful remote delete).
 * @param {ProviderSyncState} state
 * @param {string} id
 * @returns {ProviderSyncState}
 */
export const unmarkSynced = (state, id) => {
  const nextState = cloneProviderState(state);
  if (typeof id === "string") delete nextState.syncedFiles[id];
  return nextState;
};

/**
 * Drop ledger entries that exist neither locally nor in the cloud.
 * @param {ProviderSyncState} state
 * @param {Object[]} sessions
 * @param {Object[]} files
 * @returns {ProviderSyncState}
 */
export const pruneSynced = (state, sessions, files) => {
  const nextState = cloneProviderState(state);
  const keep = new Set();

  if (Array.isArray(sessions)) {
    for (const session of sessions) {
      if (session && typeof session.id === "string") keep.add(session.id);
    }
  }
  if (Array.isArray(files)) {
    for (const file of files) {
      if (file && typeof file.name === "string") keep.add(file.name);
    }
  }

  for (const id of Object.keys(nextState.syncedFiles)) {
    if (!keep.has(id)) delete nextState.syncedFiles[id];
  }

  return nextState;
};
