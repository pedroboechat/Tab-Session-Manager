import browser from "webextension-polyfill";
import log from "loglevel";
import { getSettings, setSettings } from "../settings/settings";
import getSessions from "./getSessions";
import { listFiles, uploadSession, downloadFile, deleteFile } from "./cloudProviders";
import { refreshAccessToken } from "./cloudAuth";
import { saveSession, updateSession } from "./save";
import { showSyncErrorBadge, hideBadge } from "./setBadge";

const logDir = "background/cloudSync";

const getShouldRemoveFiles = (files, sessions, removedQueue) => {
  // Files to be deleted:
  // Files in the removedQueue that do not exist in the sessions
  const shouldRemoveFiles = files
    .filter(file => removedQueue.includes(file.name))
    .filter(file => sessions.every(session => session.id !== file.name));

  return shouldRemoveFiles;
};

const getShouldDownloadFiles = (files, sessions, shouldRemoveFiles) => {
  // Filter files based on session type settings
  const syncUserSaved = getSettings("syncUserSavedSessions") !== false; // default true
  const syncRegular = getSettings("syncRegularSessions") !== false; // default true
  const syncWinClose = getSettings("syncWinCloseSessions") !== false; // default true
  const syncBrowserExit = getSettings("syncBrowserExitSessions") !== false; // default true

  files = files.filter(file => {
    const tags = file.appProperties.tag || [];
    
    // Check if session is auto-save type
    const isRegular = tags.includes("regular");
    const isWinClose = tags.includes("winClose");
    const isBrowserExit = tags.includes("browserExit");
    const isUserSaved = !isRegular && !isWinClose && !isBrowserExit;

    // Include file if its type is enabled for sync
    if (isRegular) return syncRegular;
    if (isWinClose) return syncWinClose;
    if (isBrowserExit) return syncBrowserExit;
    if (isUserSaved) return syncUserSaved;
    
    return true; // Include by default if type cannot be determined
  });

  // File to download:
  // Files that do not exist in the session or whose lastEditedTime has been updated
  // and are not included in shouldRemovedFiles
  const shouldDownloadFiles = files
    .filter(file => {
      const sameIdSession = sessions.find(session => session.id === file.name);
      if (!sameIdSession) return true;
      const isUpdated = file.appProperties.lastEditedTime > sameIdSession.lastEditedTime;
      return isUpdated;
    })
    .filter(file => !shouldRemoveFiles.includes(file));

  return shouldDownloadFiles;
};

const getShouldUploadSessions = (files, sessions, lastSyncTime) => {
  // Filter sessions based on session type settings
  const syncUserSaved = getSettings("syncUserSavedSessions") !== false; // default true
  const syncRegular = getSettings("syncRegularSessions") !== false; // default true
  const syncWinClose = getSettings("syncWinCloseSessions") !== false; // default true
  const syncBrowserExit = getSettings("syncBrowserExitSessions") !== false; // default true

  sessions = sessions.filter(session => {
    const tags = session.tag || [];
    
    // Check if session is auto-save type
    const isRegular = tags.includes("regular");
    const isWinClose = tags.includes("winClose");
    const isBrowserExit = tags.includes("browserExit");
    const isUserSaved = !isRegular && !isWinClose && !isBrowserExit;

    // Include session if its type is enabled for sync
    if (isRegular) return syncRegular;
    if (isWinClose) return syncWinClose;
    if (isBrowserExit) return syncBrowserExit;
    if (isUserSaved) return syncUserSaved;
    
    return true; // Include by default if type cannot be determined
  });

  // アップロードするべきsession:
  // lastSyncedTime以降に編集されたsessionのうち filesに存在しない または filesに存在するものよりlastEditedTimeが新しい
  const shouldUploadSessions = sessions
    .filter(session => session.lastEditedTime > lastSyncTime)
    .filter(session => {
      const sameIdFile = files.find(file => file.name === session.id);
      if (!sameIdFile) return true;
      const isUpdated = session.lastEditedTime > sameIdFile.appProperties.lastEditedTime;
      return isUpdated;
    });

  return shouldUploadSessions;
};

const syncStatus = {
  none: "none",
  pending: "pending",
  download: "download",
  upload: "upload",
  delete: "delete",
  complete: "complete",
  signInRequired: "signInRequired",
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
      .catch(() => { });
  }
};

export const getSyncStatus = () => {
  return currentSyncStatus;
};

let isSyncing = false;
export const syncCloud = async () => {
  if (isSyncing) return;
  isSyncing = true;
  log.log(logDir, "syncCloud()");
  hideBadge();

  updateSyncStatus(syncStatus.pending);
  const files = await listFiles().catch(e => null);
  if (files === null) {
    log.error(logDir, "syncCloud() listFiles");
    isSyncing = false;
    updateSyncStatus(syncStatus.none);
    return;
  }
  const sessions = (await getSessions()).filter(session => !session.tag.includes("temp"));
  const removedQueue = getSettings("removedQueue") || [];

  const lastSyncTime = getSettings("lastSyncTime") || 0;
  const currentTime = Date.now();

  const shouldRemoveFiles = getShouldRemoveFiles(files, sessions, removedQueue);
  const shouldDownloadFiles = getShouldDownloadFiles(files, sessions, shouldRemoveFiles);
  const shouldUploadSessions = getShouldUploadSessions(files, sessions, lastSyncTime);

  for (const [index, file] of shouldDownloadFiles.entries()) {
    updateSyncStatus(syncStatus.download, index + 1, shouldDownloadFiles.length);
    try {
      const downloadedSession = await downloadFile(file.id);
      const isUpdate = sessions.some(session => session.id === downloadedSession.id);
      if (isUpdate) updateSession(downloadedSession, true, false, true);
      else saveSession(downloadedSession, true, true);
    } catch (error) {
      log.error(logDir, "Failed to download file", file.id, error);
      // Continue with next file instead of getting stuck
    }
  }

  for (const [index, session] of shouldUploadSessions.entries()) {
    updateSyncStatus(syncStatus.upload, index + 1, shouldUploadSessions.length);
    const sameIdFile = files.find(file => file.name === session.id);
    if (sameIdFile) await uploadSession(session, sameIdFile.id);
    else await uploadSession(session);
  }

  for (const [index, file] of shouldRemoveFiles.entries()) {
    updateSyncStatus(syncStatus.delete, index + 1, shouldRemoveFiles.length);
    await deleteFile(file.id);
  }

  setSettings("lastSyncTime", currentTime);
  setSettings("removedQueue", []);
  isSyncing = false;
  updateSyncStatus(syncStatus.complete);
  updateSyncStatus(syncStatus.none);
  
  // Reschedule auto-sync to maintain the sync cycle
  syncCloudAuto();
};

export const pushRemovedQueue = id => {
  const { isCloudSyncEnabled } = require("./cloudProviders");
  if (!isCloudSyncEnabled()) return;

  log.log(logDir, "pushRemovedQueue()", id);
  let removedQueue = getSettings("removedQueue") || [];
  removedQueue.push(id);
  setSettings("removedQueue", removedQueue);
};

export const syncCloudAuto = () => {
  const { isCloudSyncEnabled } = require("./cloudProviders");
  const enabledAutoSync = getSettings("enabledAutoSync");
  if (!(isCloudSyncEnabled() && enabledAutoSync)) return;

  log.log(logDir, "syncCloudAuto() - scheduling sync alarm");
  // Use browser alarms instead of setTimeout for reliability in service workers
  browser.alarms.create("autoSync", { delayInMinutes: 10 / 60 }); // 10 seconds in minutes
};

// Handle the auto-sync alarm
export const handleAutoSyncAlarm = async () => {
  log.log(logDir, "handleAutoSyncAlarm()");
  const { isCloudSyncEnabled } = require("./cloudProviders");
  const enabledAutoSync = getSettings("enabledAutoSync");
  if (!(isCloudSyncEnabled() && enabledAutoSync)) return;

  try {
    // Check sign in required - handle both Google and WebDAV
    const provider = require("./cloudProviders").getCurrentProvider();
    if (provider === "google_drive") {
      await refreshAccessToken(false);
    }
    // WebDAV doesn't need token refresh, connection is tested on each request
    await syncCloud();
    // syncCloud() now handles rescheduling automatically
  } catch (e) {
    log.error(logDir, "handleAutoSyncAlarm()", "Sign in Required");
    updateSyncStatus(syncStatus.signInRequired);
    showSyncErrorBadge();
    // On error, still reschedule to try again later
    syncCloudAuto();
  }
};
