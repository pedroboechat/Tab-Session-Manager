import log from "loglevel";
import { getSettings } from "../settings/settings";
import {
  PROVIDER_TYPES,
  resolveActiveProvider,
  resolveProviderSignIn
} from "../common/providerMeta.js";
import { createProviderDispatch } from "../common/providerDispatch.js";
import {
  listFiles as listGoogleFiles,
  uploadSession as uploadGoogleSession,
  downloadFile as downloadGoogleFile,
  deleteFile as deleteGoogleFile
} from "./cloudAPIs";
import {
  listFiles as listWebDAVFiles,
  uploadSession as uploadWebDAVSession,
  downloadFile as downloadWebDAVFile,
  deleteFile as deleteWebDAVFile
} from "./webdavAPIs";

const logDir = "background/cloudProviders";

export { PROVIDER_TYPES };

const getProviderSettings = () => ({
  signedInEmail: getSettings("signedInEmail"),
  webdavSignedIn: getSettings("webdavSignedIn"),
  webdavServerUrl: getSettings("webdavServerUrl")
});

/**
 * Provider selected in settings (Google Drive is the legacy default).
 */
export const getActiveProvider = () => resolveActiveProvider(getSettings("cloudProvider"));

/**
 * Sign-in state for a specific provider.
 */
export const isProviderSignedIn = provider =>
  resolveProviderSignIn(provider, getProviderSettings());

/**
 * The active provider when it is signed in, otherwise `none`.
 */
export const getSignedInProvider = () => {
  const provider = getActiveProvider();
  return isProviderSignedIn(provider) ? provider : PROVIDER_TYPES.NONE;
};

export const isCloudSyncEnabled = () =>
  getSignedInProvider() !== PROVIDER_TYPES.NONE;

const providerDispatch = createProviderDispatch({
  [PROVIDER_TYPES.GOOGLE_DRIVE]: {
    listFiles: listGoogleFiles,
    uploadSession: uploadGoogleSession,
    downloadFile: downloadGoogleFile,
    deleteFile: deleteGoogleFile
  },
  [PROVIDER_TYPES.WEBDAV]: {
    listFiles: listWebDAVFiles,
    uploadSession: uploadWebDAVSession,
    downloadFile: downloadWebDAVFile,
    deleteFile: deleteWebDAVFile
  }
});

/**
 * List files for an explicit provider.
 * Always resolves to `{ ok, complete, files, reason }`.
 */
export const listFiles = async provider => {
  log.log(logDir, "listFiles()", provider);
  const result = await providerDispatch.listFiles(provider);
  if (!result.ok) {
    log.error(logDir, "listFiles() failed", provider, result.reason);
  }
  return result;
};

const runProviderOperation = async (operation, provider, action) => {
  try {
    return await action();
  } catch (error) {
    log.error(logDir, `${operation}() failed`, provider, error?.code || error?.message);
    throw error;
  }
};

export const uploadSession = async (provider, session, fileId = "") => {
  log.log(logDir, "uploadSession()", provider, session.id, fileId);
  return runProviderOperation("uploadSession", provider, () =>
    providerDispatch.uploadSession(provider, session, fileId)
  );
};

export const downloadFile = async (provider, fileId) => {
  log.log(logDir, "downloadFile()", provider, fileId);
  return runProviderOperation("downloadFile", provider, () =>
    providerDispatch.downloadFile(provider, fileId)
  );
};

export const deleteFile = async (provider, fileId) => {
  log.log(logDir, "deleteFile()", provider, fileId);
  return runProviderOperation("deleteFile", provider, () =>
    providerDispatch.deleteFile(provider, fileId)
  );
};
