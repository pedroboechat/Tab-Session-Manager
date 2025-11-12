import browser from "webextension-polyfill";
import log from "loglevel";
import { getSettings, setSettings } from "../settings/settings";

const logDir = "background/webdavAuth";

/**
 * WebDAV credentials structure
 */
export const getWebDAVCredentials = () => {
  return {
    serverUrl: getSettings("webdavServerUrl") || "",
    username: getSettings("webdavUsername") || "",
    password: getSettings("webdavPassword") || ""
  };
};

/**
 * Set WebDAV credentials
 */
export const setWebDAVCredentials = (serverUrl, username, password) => {
  setSettings("webdavServerUrl", serverUrl);
  setSettings("webdavUsername", username);
  setSettings("webdavPassword", password);
};

/**
 * Clear WebDAV credentials
 */
export const clearWebDAVCredentials = () => {
  setSettings("webdavServerUrl", "");
  setSettings("webdavUsername", "");
  setSettings("webdavPassword", "");
};

/**
 * Test WebDAV connection with provided credentials
 */
export const testWebDAVCredentials = async (serverUrl, username, password) => {
  log.log(logDir, "testWebDAVCredentials()");
  
  try {
    // Temporarily set credentials for testing
    const originalCredentials = getWebDAVCredentials();
    setWebDAVCredentials(serverUrl, username, password);
    
    // Import the test function from webdavAPIs
    const { testWebDAVConnection } = await import("./webdavAPIs.js");
    const isValid = await testWebDAVConnection();
    
    // Restore original credentials
    setWebDAVCredentials(
      originalCredentials.serverUrl,
      originalCredentials.username,
      originalCredentials.password
    );
    
    return isValid;
  } catch (error) {
    log.error(logDir, "testWebDAVCredentials()", error);
    return false;
  }
};

/**
 * Sign in to WebDAV (store credentials and test connection)
 */
export const signInWebDAV = async (serverUrl, username, password) => {
  log.log(logDir, "signInWebDAV()");
  
  try {
    // Validate input
    if (!serverUrl || !username || !password) {
      throw new Error("All WebDAV credentials are required");
    }
    
    // Validate URL format
    let validatedUrl = serverUrl;
    if (!validatedUrl.startsWith("http://") && !validatedUrl.startsWith("https://")) {
      validatedUrl = "https://" + validatedUrl;
    }
    
    // Ensure URL ends with a slash for WebDAV root
    if (!validatedUrl.endsWith("/")) {
      validatedUrl += "/";
    }
    
    // Test connection with provided credentials
    const isValid = await testWebDAVCredentials(validatedUrl, username, password);
    if (!isValid) {
      throw new Error("Unable to connect to WebDAV server with provided credentials");
    }
    
    // Store credentials if connection test passes
    setWebDAVCredentials(validatedUrl, username, password);
    setSettings("webdavSignedIn", true);
    setSettings("cloudProvider", "webdav");
    setSettings("lastSyncTime", 0);
    setSettings("removedQueue", []);
    
    // Trigger initial sync after sign-in
    try {
      const { syncCloud } = await import("./cloudSync.js");
      syncCloud().catch(error => {
        log.error(logDir, "Initial sync after sign-in failed", error);
      });
    } catch (error) {
      log.error(logDir, "Failed to import syncCloud", error);
    }
    
    log.log(logDir, "=>signInWebDAV() success");
    return true;
  } catch (error) {
    log.error(logDir, "signInWebDAV()", error);
    return false;
  }
};

/**
 * Sign out from WebDAV (clear credentials)
 */
export const signOutWebDAV = async () => {
  log.log(logDir, "signOutWebDAV()");
  
  try {
    clearWebDAVCredentials();
    setSettings("webdavSignedIn", false);
    setSettings("cloudProvider", "google_drive");
    setSettings("lastSyncTime", 0);
    setSettings("removedQueue", []);
    
    log.log(logDir, "=>signOutWebDAV() success");
    return true;
  } catch (error) {
    log.error(logDir, "signOutWebDAV()", error);
    return false;
  }
};

/**
 * Check if user is signed in to WebDAV
 */
export const isSignedInWebDAV = () => {
  const credentials = getWebDAVCredentials();
  return getSettings("webdavSignedIn") && 
         credentials.serverUrl && 
         credentials.username && 
         credentials.password;
};

/**
 * Get WebDAV connection status
 */
export const getWebDAVStatus = () => {
  const isSignedIn = isSignedInWebDAV();
  const credentials = getWebDAVCredentials();
  
  return {
    isSignedIn,
    serverUrl: credentials.serverUrl,
    username: credentials.username,
    hasPassword: !!credentials.password
  };
};

/**
 * Validate WebDAV server URL
 */
export const validateWebDAVUrl = (url) => {
  if (!url) return false;
  
  try {
    // Add protocol if missing
    let fullUrl = url;
    if (!fullUrl.startsWith("http://") && !fullUrl.startsWith("https://")) {
      fullUrl = "https://" + fullUrl;
    }
    
    // Parse URL to validate format
    const parsedUrl = new URL(fullUrl);
    
    // Check if it's a valid HTTP/HTTPS URL
    return parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:";
  } catch (error) {
    return false;
  }
};

/**
 * Format WebDAV server URL for display
 */
export const formatWebDAVUrl = (url) => {
  if (!url) return "";
  
  try {
    const parsedUrl = new URL(url);
    return `${parsedUrl.protocol}//${parsedUrl.hostname}${parsedUrl.pathname}`;
  } catch (error) {
    return url;
  }
};

/**
 * Handle WebDAV authentication errors
 */
export const handleWebDAVAuthError = (error) => {
  log.error(logDir, "WebDAV authentication error", error);
  
  // Clear credentials on authentication failure
  if (error.message.includes("401") || error.message.includes("Unauthorized")) {
    clearWebDAVCredentials();
    setSettings("webdavSignedIn", false);
  }
};

/**
 * Request WebDAV permissions
 */
export const requestWebDAVPermissions = async (serverUrl) => {
  try {
    // Extract origin from server URL
    const url = new URL(serverUrl);
    const origin = url.origin;
    
    // Request permissions for the WebDAV server
    const permissions = {
      origins: [`${origin}/*`]
    };
    
    const isGranted = await browser.permissions.request(permissions);
    return isGranted;
  } catch (error) {
    log.error(logDir, "requestWebDAVPermissions()", error);
    return false;
  }
};
