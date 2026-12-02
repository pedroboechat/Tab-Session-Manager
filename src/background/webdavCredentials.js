/**
 * WebDAV credential storage adapter.
 *
 * Credentials live in extension settings so the background clients can read
 * them through `getWebDAVCredentials`. This module deliberately does not import
 * the WebDAV API/client module, which keeps storage and transport layers
 * independent.
 */
import { getSettings, setSettings } from "../settings/settings.js";

/**
 * Read the stored WebDAV credentials. Missing settings become empty strings so
 * callers can rely on a stable shape.
 * @returns {{serverUrl: string, username: string, password: string}}
 */
export const getWebDAVCredentials = () => {
  return {
    serverUrl: getSettings("webdavServerUrl") || "",
    username: getSettings("webdavUsername") || "",
    password: getSettings("webdavPassword") || ""
  };
};

/**
 * Persist WebDAV credentials.
 * @param {string} serverUrl
 * @param {string} username
 * @param {string} password
 * @returns {Promise<void>}
 */
export const setWebDAVCredentials = async (serverUrl, username, password) => {
  await setSettings("webdavServerUrl", serverUrl);
  await setSettings("webdavUsername", username);
  await setSettings("webdavPassword", password);
};

/**
 * Remove stored WebDAV credentials.
 * @returns {Promise<void>}
 */
export const clearWebDAVCredentials = async () => {
  await setSettings("webdavServerUrl", "");
  await setSettings("webdavUsername", "");
  await setSettings("webdavPassword", "");
};
