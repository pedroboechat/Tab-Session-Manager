import browser from "webextension-polyfill";
import log from "loglevel";
import { getSettings, setSettings } from "../settings/settings";
import { loadCloudSyncState, saveCloudSyncState } from "./cloudSyncState.js";
import { ensureProviderIdentity, normalizeIdentityUrl } from "../common/cloudSyncStateModel.js";
import {
  normalizeWebDAVUrl,
  isHttp,
  getPermissionOrigin,
  validateWebDAVUrl
} from "../common/webdavUrl.js";
import { encodeBasicAuth } from "../common/webdavAuthHeader.js";
import {
  getWebDAVCredentials,
  setWebDAVCredentials,
  clearWebDAVCredentials
} from "./webdavCredentials.js";

export { getWebDAVCredentials, setWebDAVCredentials, clearWebDAVCredentials, validateWebDAVUrl };

const logDir = "background/webdavAuth";
const TEST_TIMEOUT_MS = 15000;

/**
 * Test a specific credential set without reading or mutating stored settings.
 * The caller passes the credentials in, so a failed test can never overwrite
 * the currently signed-in account.
 */
const testConnection = async (serverUrl, username, password) => {
  const authHeader = encodeBasicAuth(username, password);
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timeout =
    controller && typeof setTimeout === "function"
      ? setTimeout(() => controller.abort(), TEST_TIMEOUT_MS)
      : null;

  try {
    const response = await fetch(serverUrl, {
      method: "PROPFIND",
      headers: {
        Authorization: authHeader,
        Depth: "0"
      },
      signal: controller ? controller.signal : undefined
    });
    return response.ok;
  } finally {
    if (timeout !== null) clearTimeout(timeout);
  }
};

/**
 * Test WebDAV connection with explicitly provided credentials.
 * Never reads from or writes to stored credentials.
 */
export const testWebDAVCredentials = async (serverUrl, username, password) => {
  log.log(logDir, "testWebDAVCredentials()");

  const normalizedUrl = normalizeWebDAVUrl(serverUrl);
  if (!validateWebDAVUrl(serverUrl) || normalizedUrl === "") return false;
  if (!username || !password) return false;

  try {
    return await testConnection(normalizedUrl, username, password);
  } catch (error) {
    log.error(logDir, "testWebDAVCredentials()", error);
    return false;
  }
};

/**
 * Sign in to WebDAV: normalize/validate the URL, test the supplied credentials,
 * then persist them and reset only the WebDAV provider state when the
 * server/username identity changes.
 */
export const signInWebDAV = async (serverUrl, username, password) => {
  log.log(logDir, "signInWebDAV()");

  try {
    if (!serverUrl || !username || !password) {
      throw new Error("All WebDAV credentials are required");
    }
    if (!validateWebDAVUrl(serverUrl)) {
      throw new Error("Invalid WebDAV server URL");
    }

    const normalizedUrl = normalizeWebDAVUrl(serverUrl);
    const isValid = await testWebDAVCredentials(normalizedUrl, username, password);
    if (!isValid) {
      throw new Error("Unable to connect to WebDAV server with provided credentials");
    }

    // Store only after a successful test.
    await setWebDAVCredentials(normalizedUrl, username, password);
    await setSettings("webdavSignedIn", true);
    await setSettings("cloudProvider", "webdav");

    const identity = `${normalizeIdentityUrl(normalizedUrl)}|${username}`;
    const currentState = loadCloudSyncState();
    await saveCloudSyncState(ensureProviderIdentity(currentState, "webdav", identity));

    // Trigger an initial sync after sign-in.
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
 * Sign out of WebDAV by clearing credentials only. The WebDAV provider's
 * ledger, queue, and identity are retained so signing back into the same
 * server does not discard sync state, and the selected provider is untouched.
 */
export const signOutWebDAV = async () => {
  log.log(logDir, "signOutWebDAV()");

  try {
    await clearWebDAVCredentials();
    await setSettings("webdavSignedIn", false);

    log.log(logDir, "=>signOutWebDAV() success");
    return true;
  } catch (error) {
    log.error(logDir, "signOutWebDAV()", error);
    return false;
  }
};

/**
 * Check if user is signed in to WebDAV.
 */
export const isSignedInWebDAV = () => {
  const credentials = getWebDAVCredentials();
  return Boolean(
    getSettings("webdavSignedIn") &&
    credentials.serverUrl &&
    credentials.username &&
    credentials.password
  );
};

/**
 * Get WebDAV connection status. Never includes the password.
 */
export const getWebDAVStatus = () => {
  const credentials = getWebDAVCredentials();

  return {
    isSignedIn: isSignedInWebDAV(),
    serverUrl: credentials.serverUrl,
    username: credentials.username,
    hasPassword: !!credentials.password
  };
};

/**
 * Format WebDAV server URL for display, preserving a non-default port.
 */
export const formatWebDAVUrl = url => {
  if (!url) return "";

  try {
    const parsedUrl = new URL(url);
    return `${parsedUrl.protocol}//${parsedUrl.host}${parsedUrl.pathname}`;
  } catch (error) {
    return url;
  }
};

/**
 * Handle WebDAV authentication errors. A 401 signs the provider out locally.
 */
export const handleWebDAVAuthError = error => {
  log.error(logDir, "WebDAV authentication error", error);

  const message = String((error && error.message) || error || "");
  if (message.includes("401") || message.includes("Unauthorized")) {
    clearWebDAVCredentials();
    setSettings("webdavSignedIn", false);
  }
};

/**
 * Request host permissions for a WebDAV server. Match patterns must omit the
 * port because Firefox rejects port-qualified patterns.
 */
export const requestWebDAVPermissions = async serverUrl => {
  try {
    const origin = getPermissionOrigin(serverUrl);
    if (origin === "") return false;

    const isGranted = await browser.permissions.request({
      origins: [`${origin}/*`]
    });
    return isGranted;
  } catch (error) {
    log.error(logDir, "requestWebDAVPermissions()", error);
    return false;
  }
};

// Keep the HTTP-warning helper reachable from the background auth surface.
export { isHttp };
