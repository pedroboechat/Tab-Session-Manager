import browser from "webextension-polyfill";
import log from "loglevel";
import { getSettings } from "../settings/settings";
import getSessions from "./getSessions";
import {
  getActiveProvider,
  isProviderSignedIn,
  isCloudSyncEnabled,
  listFiles,
  uploadSession,
  downloadFile,
  deleteFile
} from "./cloudProviders";
import { ensureCloudSyncState, mergeCloudSyncState, updateCloudSyncState } from "./cloudSyncState";
import { normalizeIdentityUrl } from "../common/cloudSyncStateModel.js";
import { createSerializedRemovedQueue } from "../common/removedQueue.js";
import { PROVIDER_TYPES } from "../common/providerMeta.js";
import { createCloudSyncEngine } from "../common/cloudSyncEngine.js";
import { classifySyncError } from "../common/syncErrorStatus.js";
import { refreshAccessToken } from "./cloudAuth";
import { saveSession, updateSession } from "./save";
import { showSyncErrorBadge, hideBadge } from "./setBadge";
import Sessions from "./sessions";

const logDir = "background/cloudSync";

const syncStatus = {
  none: "none",
  pending: "pending",
  download: "download",
  upload: "upload",
  delete: "delete",
  complete: "complete",
  signInRequired: "signInRequired",
  error: "error"
};

let currentSyncStatus = {
  status: syncStatus.none,
  progress: 0,
  total: 0
};

const updateSyncStatus = (status, progress = 0, total = 0) => {
  currentSyncStatus = {
    status: status,
    progress: progress,
    total: total
  };
  if (status !== syncStatus.none) {
    browser.runtime
      .sendMessage({ message: "updateSyncStatus", syncStatus: currentSyncStatus })
      .catch(() => {});
  }
};

export const getSyncStatus = () => {
  return currentSyncStatus;
};

const getSyncSettings = () => ({
  syncUserSavedSessions: getSettings("syncUserSavedSessions"),
  syncRegularSessions: getSettings("syncRegularSessions"),
  syncWinCloseSessions: getSettings("syncWinCloseSessions"),
  syncBrowserExitSessions: getSettings("syncBrowserExitSessions"),
  syncRemoteDeletions: getSettings("syncRemoteDeletions")
});

const getProviderIdentity = provider => {
  if (provider === PROVIDER_TYPES.GOOGLE_DRIVE) {
    const email = getSettings("signedInEmail");
    return typeof email === "string" && email.trim() !== "" ? email : null;
  }
  if (provider === PROVIDER_TYPES.WEBDAV) {
    const serverUrl = normalizeIdentityUrl(getSettings("webdavServerUrl"));
    const username = getSettings("webdavUsername") || "";
    if (serverUrl === "" && username === "") return null;
    return `${serverUrl}|${username}`;
  }
  return null;
};

const getSyncContext = provider => ({
  provider,
  identity: getProviderIdentity(provider)
});

const engine = createCloudSyncEngine({
  listFiles: provider => listFiles(provider),
  upload: (provider, session, fileId) => uploadSession(provider, session, fileId),
  download: (provider, fileId) => downloadFile(provider, fileId),
  delete: (provider, fileId) => deleteFile(provider, fileId),
  getSessions: () => getSessions(),
  loadState: () => ensureCloudSyncState(),
  saveState: (state, meta) => mergeCloudSyncState(state, meta),
  importSession: async (session, isUpdate) => {
    if (isUpdate) await updateSession(session, true, false, true);
    else await saveSession(session, true, true);
  },
  deleteLocalSession: id => Sessions.delete(id),
  notifyDeleted: id =>
    browser.runtime.sendMessage({ message: "deleteSession", id: id }).catch(() => {}),
  now: () => Date.now(),
  getContext: () => {
    const provider = getActiveProvider();
    return getSyncContext(provider);
  },
  reschedule: () => syncCloudAuto()
});

export const syncCloud = async () => {
  log.log(logDir, "syncCloud()");
  hideBadge();

  const provider = getActiveProvider();
  if (provider === PROVIDER_TYPES.NONE || !isProviderSignedIn(provider)) {
    updateSyncStatus(syncStatus.signInRequired);
    return;
  }

  const identity = getProviderIdentity(provider);
  updateSyncStatus(syncStatus.pending);

  try {
    const result = await engine.run({
      provider,
      identity,
      settings: getSyncSettings()
    });

    if (result.status === "complete") {
      updateSyncStatus(syncStatus.complete);
      updateSyncStatus(syncStatus.none);
    } else if (result.status === "signInRequired") {
      log.error(logDir, "syncCloud() authorization required", result.reason);
      updateSyncStatus(syncStatus.signInRequired);
      showSyncErrorBadge();
    } else if (result.status === "listError") {
      log.error(logDir, "syncCloud() list failed", result.reason);
      updateSyncStatus(syncStatus.error);
      showSyncErrorBadge();
    } else if (result.status === "skipped") {
      return;
    } else {
      log.error(logDir, "syncCloud() incomplete sync", result.status, result.reason);
      updateSyncStatus(syncStatus.error);
      showSyncErrorBadge();
    }
    return result;
  } catch (error) {
    const classification = classifySyncError(error);
    log.error(
      logDir,
      "syncCloud() failed",
      classification.status,
      error?.code || error?.reason || error?.message
    );
    updateSyncStatus(
      classification.status === "signInRequired" ? syncStatus.signInRequired : syncStatus.error
    );
    if (classification.showBadge) showSyncErrorBadge();
    throw error;
  }
};

const removedQueuePusher = createSerializedRemovedQueue({
  updateState: async updater => {
    await ensureCloudSyncState();
    return updateCloudSyncState(updater);
  },
  getProvider: () => getActiveProvider()
});

export const pushRemovedQueue = async id => {
  if (!isCloudSyncEnabled()) return;

  log.log(logDir, "pushRemovedQueue()", id);
  try {
    await removedQueuePusher.push(id);
  } catch (error) {
    log.error(logDir, "pushRemovedQueue()", error);
  }
};

export const syncCloudAuto = () => {
  const enabledAutoSync = getSettings("enabledAutoSync");
  if (!(isCloudSyncEnabled() && enabledAutoSync)) {
    browser.alarms.clear("autoSync");
    return;
  }

  log.log(logDir, "syncCloudAuto() - scheduling sync alarm");
  // Use browser alarms instead of setTimeout for reliability in service workers
  browser.alarms.create("autoSync", { delayInMinutes: 10 / 60 }); // 10 seconds in minutes
};

// Handle the auto-sync alarm
export const handleAutoSyncAlarm = async () => {
  log.log(logDir, "handleAutoSyncAlarm()");
  const enabledAutoSync = getSettings("enabledAutoSync");
  if (!(isCloudSyncEnabled() && enabledAutoSync)) return;

  try {
    const provider = getActiveProvider();
    if (provider === PROVIDER_TYPES.GOOGLE_DRIVE) {
      await refreshAccessToken(false);
    }
    // WebDAV needs no token refresh; credentials are tested per request.
    await syncCloud();
  } catch (e) {
    log.error(logDir, "handleAutoSyncAlarm()", "Sign in Required");
    updateSyncStatus(syncStatus.signInRequired);
    showSyncErrorBadge();
    // On error, still reschedule to try again later
    syncCloudAuto();
  }
};
