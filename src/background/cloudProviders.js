import log from "loglevel";
import { getSettings } from "../settings/settings";
import { listFiles as listGoogleFiles, uploadSession as uploadGoogleSession, downloadFile as downloadGoogleFile, deleteFile as deleteGoogleFile } from "./cloudAPIs";
import { listFiles as listWebDAVFiles, uploadSession as uploadWebDAVSession, downloadFile as downloadWebDAVFile, deleteFile as deleteWebDAVFile } from "./webdavAPIs";

const logDir = "background/cloudProviders";

/**
 * Cloud provider types
 */
export const PROVIDER_TYPES = {
  GOOGLE_DRIVE: "google_drive",
  WEBDAV: "webdav",
  NONE: "none"
};

/**
 * Get the current cloud provider
 */
export const getCurrentProvider = () => {
  const provider = getSettings("cloudProvider");
  if (provider === "webdav") return PROVIDER_TYPES.WEBDAV;
  if (getSettings("signedInEmail")) return PROVIDER_TYPES.GOOGLE_DRIVE;
  return PROVIDER_TYPES.NONE;
};

/**
 * Check if any cloud provider is configured
 */
export const isCloudSyncEnabled = () => {
  return getCurrentProvider() !== PROVIDER_TYPES.NONE;
};

/**
 * Get provider-specific file list
 */
export const listFiles = async () => {
  const provider = getCurrentProvider();
  log.log(logDir, "listFiles()", provider);
  
  try {
    switch (provider) {
      case PROVIDER_TYPES.GOOGLE_DRIVE:
        return await listGoogleFiles();
      case PROVIDER_TYPES.WEBDAV:
        return await listWebDAVFiles();
      default:
        throw new Error("No cloud provider configured");
    }
  } catch (error) {
    log.error(logDir, "listFiles() failed", error);
    throw error;
  }
};

/**
 * Upload session to cloud provider
 */
export const uploadSession = async (session, fileId = "") => {
  const provider = getCurrentProvider();
  log.log(logDir, "uploadSession()", provider, session.id, fileId);
  
  try {
    switch (provider) {
      case PROVIDER_TYPES.GOOGLE_DRIVE:
        return await uploadGoogleSession(session, fileId);
      case PROVIDER_TYPES.WEBDAV:
        return await uploadWebDAVSession(session, fileId);
      default:
        throw new Error("No cloud provider configured");
    }
  } catch (error) {
    log.error(logDir, "uploadSession() failed", error);
    throw error;
  }
};

/**
 * Download file from cloud provider
 */
export const downloadFile = async (fileId) => {
  const provider = getCurrentProvider();
  log.log(logDir, "downloadFile()", provider, fileId);
  
  try {
    switch (provider) {
      case PROVIDER_TYPES.GOOGLE_DRIVE:
        return await downloadGoogleFile(fileId);
      case PROVIDER_TYPES.WEBDAV:
        return await downloadWebDAVFile(fileId);
      default:
        throw new Error("No cloud provider configured");
    }
  } catch (error) {
    log.error(logDir, "downloadFile() failed", error);
    throw error;
  }
};

/**
 * Delete file from cloud provider
 */
export const deleteFile = async (fileId) => {
  const provider = getCurrentProvider();
  log.log(logDir, "deleteFile()", provider, fileId);
  
  try {
    switch (provider) {
      case PROVIDER_TYPES.GOOGLE_DRIVE:
        return await deleteGoogleFile(fileId);
      case PROVIDER_TYPES.WEBDAV:
        return await deleteWebDAVFile(fileId);
      default:
        throw new Error("No cloud provider configured");
    }
  } catch (error) {
    log.error(logDir, "deleteFile() failed", error);
    throw error;
  }
};

/**
 * Delete all files from cloud provider
 */
export const deleteAllFiles = async () => {
  const provider = getCurrentProvider();
  log.log(logDir, "deleteAllFiles()", provider);
  
  try {
    const files = await listFiles();
    for (const file of files) {
      await deleteFile(file.id || file.name);
    }
    log.log(logDir, "=>deleteAllFiles() completed");
  } catch (error) {
    log.error(logDir, "deleteAllFiles() failed", error);
    throw error;
  }
};

/**
 * Get provider-specific sign-in status
 */
export const getSignInStatus = () => {
  const provider = getCurrentProvider();
  
  switch (provider) {
    case PROVIDER_TYPES.GOOGLE_DRIVE:
      return {
        isSignedIn: !!getSettings("signedInEmail"),
        email: getSettings("signedInEmail"),
        provider: PROVIDER_TYPES.GOOGLE_DRIVE
      };
    case PROVIDER_TYPES.WEBDAV:
      const webdavStatus = getSettings("webdavSignedIn");
      const serverUrl = getSettings("webdavServerUrl");
      return {
        isSignedIn: webdavStatus && serverUrl,
        serverUrl: serverUrl,
        provider: PROVIDER_TYPES.WEBDAV
      };
    default:
      return {
        isSignedIn: false,
        provider: PROVIDER_TYPES.NONE
      };
  }
};

/**
 * Get provider-friendly name
 */
export const getProviderName = (provider = null) => {
  const currentProvider = provider || getCurrentProvider();
  
  switch (currentProvider) {
    case PROVIDER_TYPES.GOOGLE_DRIVE:
      return "Google Drive";
    case PROVIDER_TYPES.WEBDAV:
      return "WebDAV";
    default:
      return "None";
  }
};

/**
 * Get provider-specific configuration
 */
export const getProviderConfig = () => {
  const provider = getCurrentProvider();
  
  switch (provider) {
    case PROVIDER_TYPES.GOOGLE_DRIVE:
      return {
        provider: PROVIDER_TYPES.GOOGLE_DRIVE,
        name: "Google Drive",
        icon: "/icons/google_signin.png"
      };
    case PROVIDER_TYPES.WEBDAV:
      return {
        provider: PROVIDER_TYPES.WEBDAV,
        name: "WebDAV",
        icon: "/icons/icon.png", // Use default icon for WebDAV
        serverUrl: getSettings("webdavServerUrl")
      };
    default:
      return null;
  }
};

/**
 * Handle provider-specific authentication errors
 */
export const handleAuthError = (error) => {
  const provider = getCurrentProvider();
  
  log.error(logDir, `Authentication error for ${provider}`, error);
  
  // Handle provider-specific auth cleanup
  if (provider === PROVIDER_TYPES.WEBDAV) {
    // Import WebDAV auth error handler
    import("./webdavAuth.js").then(({ handleWebDAVAuthError }) => {
      handleWebDAVAuthError(error);
    });
  }
  // Google Drive auth errors are handled by the existing cloudAuth module
};
