/**
 * Pure, injectable cloud-sync engine.
 *
 * The engine owns the destructive decision ladder. It never touches browser
 * APIs directly: the background adapter injects every provider operation,
 * persistence call, and notification. That keeps the deletion rules fully
 * testable and makes a provider/identity change abortable before any write.
 *
 * Provider operations are always called with the snapshot provider as the
 * first argument, so a state write can never leak into another provider:
 *   listFiles(provider) -> { ok, complete, files, reason }
 *   upload(provider, session, fileId?)
 *   download(provider, fileId)
 *   delete(provider, fileId)
 */
import {
  getShouldRemoveFiles,
  getShouldDownloadFiles,
  getShouldUploadSessions,
  getShouldDeleteSessions,
  isFileListSuspicious,
  getLedgerAdoptions,
  getQueueCleanup
} from "./cloudSyncPlan.js";
import {
  getProviderState,
  withProviderState,
  ensureProviderIdentity,
  markSynced,
  unmarkSynced,
  pruneSynced
} from "./cloudSyncStateModel.js";
import { getSessionType, SESSION_TYPES } from "./sessionType.js";

const noop = async () => {};

const isAuthReason = reason => {
  const text = String(reason || "").toLowerCase();
  return /auth|unauthor|signin|sign_in|401|403|token/.test(text);
};

const getListFailureStatus = reason => (isAuthReason(reason) ? "signInRequired" : "listError");

const getUsableFiles = files => {
  if (!Array.isArray(files)) return [];
  return files.filter(file => file && typeof file.name === "string" && file.name !== "");
};

const getSessionEditedTime = (session, file) => {
  if (session && typeof session.lastEditedTime === "number") return session.lastEditedTime;
  if (file && typeof file.appProperties?.lastEditedTime === "number") {
    return file.appProperties.lastEditedTime;
  }
  return 0;
};

/**
 * Create a sync engine bound to the supplied dependencies.
 *
 * @param {Object} deps
 * @param {(provider: string) => Promise<Object>} deps.listFiles
 * @param {(provider: string, session: Object, fileId?: string) => Promise<void>} deps.upload
 * @param {(provider: string, fileId: string) => Promise<Object>} deps.download
 * @param {(provider: string, fileId: string) => Promise<void>} deps.delete
 * @param {() => Promise<Object[]>} deps.getSessions
 * @param {() => Promise<Object>|Object} deps.loadState
 * @param {(state: Object) => Promise<void>|void} deps.saveState
 * @param {(session: Object, isUpdate: boolean) => Promise<void>} deps.importSession
 * @param {(id: string) => Promise<void>} deps.deleteLocalSession
 * @param {(id: string) => Promise<void>} deps.notifyDeleted
 * @param {() => number} deps.now
 * @param {() => {provider: string, identity: string|null}} [deps.getContext]
 * @param {() => void} [deps.reschedule]
 */
export const createCloudSyncEngine = deps => {
  const {
    listFiles,
    upload,
    download,
    delete: deleteRemote,
    getSessions,
    loadState,
    saveState,
    importSession = noop,
    deleteLocalSession = noop,
    notifyDeleted = noop,
    now = () => Date.now(),
    getContext,
    reschedule
  } = deps;

  let isSyncing = false;

  const isContextCurrent = (provider, identity) => {
    if (typeof getContext !== "function") return true;
    const current = getContext();
    return Boolean(current && current.provider === provider && current.identity === identity);
  };

  const runInternal = async ({ provider, identity, settings = {} }) => {
    let allState = (await loadState()) || {};
    allState = ensureProviderIdentity(allState, provider, identity);
    const providerState = getProviderState(allState, provider);

    let listResult;
    try {
      listResult = await listFiles(provider);
    } catch (error) {
      return {
        ok: false,
        status: getListFailureStatus(error?.code || error?.message),
        reason: error?.message || "list_failed"
      };
    }

    if (!listResult || !listResult.ok) {
      return {
        ok: false,
        status: getListFailureStatus(listResult?.reason),
        reason: listResult?.reason || "list_failed"
      };
    }

    if (!listResult.complete) {
      return { ok: false, status: "incomplete", reason: "incomplete_list" };
    }

    const files = getUsableFiles(listResult.files);
    if (isFileListSuspicious(files, providerState, settings)) {
      return { ok: false, status: "suspicious", reason: "suspicious_list" };
    }

    const rawSessions = await getSessions();
    const sessions = (Array.isArray(rawSessions) ? rawSessions : []).filter(
      session => session && getSessionType(session) !== SESSION_TYPES.TEMP
    );

    // Deletion candidates are computed first so their ids can never be
    // re-uploaded during this pass.
    const shouldRemoveFiles = getShouldRemoveFiles(files, sessions, providerState.removedQueue);
    const shouldDeleteSessions = getShouldDeleteSessions(files, sessions, providerState, settings);
    const deletingIds = new Set(shouldDeleteSessions.map(session => session.id));

    const shouldUploadSessions = getShouldUploadSessions(
      files,
      sessions,
      providerState,
      settings
    ).filter(session => !deletingIds.has(session.id));

    const shouldDownloadFiles = getShouldDownloadFiles(
      files,
      sessions,
      settings,
      shouldRemoveFiles
    );

    let workingState = providerState;
    let adopted = 0;

    // Existing cloud files without a ledger entry are adopted, never uploaded.
    for (const file of getLedgerAdoptions(files, providerState)) {
      workingState = markSynced(workingState, file.name, getSessionEditedTime(null, file));
      adopted += 1;
    }

    if (!isContextCurrent(provider, identity)) {
      return { ok: false, status: "aborted", reason: "context_changed" };
    }

    let downloadFailed = false;
    let downloaded = 0;
    for (const file of shouldDownloadFiles) {
      if (!isContextCurrent(provider, identity)) {
        return { ok: false, status: "aborted", reason: "context_changed" };
      }
      try {
        const downloadedSession = await download(provider, file.id);
        // The provider handle (`file.id`) is not the session id; the payload
        // must agree with the listed name or the ledger would point at the
        // wrong session. Treat a mismatch as a failed download.
        if (!downloadedSession || downloadedSession.id !== file.name) {
          downloadFailed = true;
          continue;
        }
        const isUpdate = sessions.some(session => session.id === downloadedSession.id);
        await importSession(downloadedSession, isUpdate);
        workingState = markSynced(
          workingState,
          file.name,
          getSessionEditedTime(downloadedSession, file)
        );
        downloaded += 1;
      } catch {
        downloadFailed = true;
      }
    }

    if (!isContextCurrent(provider, identity)) {
      return { ok: false, status: "aborted", reason: "context_changed" };
    }

    let uploaded = 0;
    for (const session of shouldUploadSessions) {
      if (!isContextCurrent(provider, identity)) {
        return { ok: false, status: "aborted", reason: "context_changed" };
      }
      const sameIdFile = files.find(file => file.name === session.id);
      // A failed upload throws so the caller retries and no ledger advances.
      await upload(provider, session, sameIdFile ? sameIdFile.id : "");
      workingState = markSynced(workingState, session.id, session.lastEditedTime);
      uploaded += 1;
    }

    if (!isContextCurrent(provider, identity)) {
      return { ok: false, status: "aborted", reason: "context_changed" };
    }

    let deletedRemote = 0;
    const deletedQueueIds = [];
    for (const file of shouldRemoveFiles) {
      if (!isContextCurrent(provider, identity)) {
        return { ok: false, status: "aborted", reason: "context_changed" };
      }
      // The provider client treats DELETE 404 as success. Only after success do
      // we drop the ledger entry and queue entry for this session.
      await deleteRemote(provider, file.id);
      workingState = unmarkSynced(workingState, file.name);
      workingState = {
        ...workingState,
        removedQueue: workingState.removedQueue.filter(id => id !== file.name)
      };
      deletedQueueIds.push(file.name);
      deletedRemote += 1;
    }

    const deletedLocalIds = new Set();
    if (!downloadFailed) {
      for (const session of shouldDeleteSessions) {
        if (!isContextCurrent(provider, identity)) {
          return { ok: false, status: "aborted", reason: "context_changed" };
        }
        await deleteLocalSession(session.id);
        await notifyDeleted(session.id);
        deletedLocalIds.add(session.id);
      }
    }

    // Drop queue entries that exist neither in the cloud nor locally so a
    // never-uploaded local deletion cannot pin `needsSync` forever.
    const remainingQueue = getQueueCleanup(files, sessions, workingState);
    workingState = { ...workingState, removedQueue: remainingQueue };

    const successfulAt = now();
    let nextAllState = withProviderState(allState, provider, {
      ...workingState,
      lastSuccessfulListAt: successfulAt,
      hasCompletedInitialSync: true,
      removedQueue: remainingQueue
    });

    const remainingSessions = sessions.filter(session => !deletedLocalIds.has(session.id));
    nextAllState = withProviderState(nextAllState, provider, state =>
      pruneSynced(state, remainingSessions, files)
    );

    if (!isContextCurrent(provider, identity)) {
      return { ok: false, status: "aborted", reason: "context_changed" };
    }

    await saveState(nextAllState, {
      provider,
      baselineQueue: providerState.removedQueue,
      deletedQueueIds
    });

    return {
      ok: true,
      status: "complete",
      adopted,
      downloaded,
      uploaded,
      deletedRemote,
      deletedLocal: deletedLocalIds.size,
      downloadFailed
    };
  };

  const run = async context => {
    if (isSyncing) return { ok: false, status: "skipped", reason: "already_syncing" };
    isSyncing = true;
    try {
      return await runInternal(context);
    } finally {
      isSyncing = false;
      if (typeof reschedule === "function") {
        try {
          reschedule();
        } catch {
          // Rescheduling is best-effort and must never mask a sync result.
        }
      }
    }
  };

  return { run, getIsSyncing: () => isSyncing };
};
