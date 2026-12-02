import log from "loglevel";
import { getWebDAVCredentials } from "./webdavCredentials.js";
import { parsePropfind } from "./offscreen.js";
import { createWebDAVClient } from "../common/webdavClient.js";

const logDir = "background/webdavAPIs";

const client = createWebDAVClient({
  fetchImpl: (...args) => fetch(...args),
  getCredentials: () => getWebDAVCredentials(),
  parsePropfind,
  now: () => Date.now()
});

export const listFiles = async () => {
  log.log(logDir, "listFiles()");
  const result = await client.listFiles();
  if (!result.ok) {
    log.error(logDir, "listFiles()", result.reason);
  } else if (!result.complete) {
    log.warn(logDir, "listFiles() incomplete", result.reason);
  }
  return result;
};

export const uploadSession = async (session, fileId = "") => {
  log.log(logDir, "uploadSession()", session.id, fileId);
  const result = await client.uploadSession(session, fileId).catch(error => {
    log.error(logDir, "uploadSession()", error.reason || error.message);
    throw error;
  });
  if (!result.propertiesSet) {
    log.warn(logDir, "uploadSession() metadata not persisted; a fallback GET will recover it");
  }
  return result;
};

export const downloadFile = async fileId => {
  log.log(logDir, "downloadFile()", fileId);
  return client.downloadFile(fileId).catch(error => {
    log.error(logDir, "downloadFile()", error.reason || error.message);
    throw error;
  });
};

export const deleteFile = async fileId => {
  log.log(logDir, "deleteFile()", fileId);
  return client.deleteFile(fileId).catch(error => {
    log.error(logDir, "deleteFile()", error.reason || error.message);
    throw error;
  });
};

export const testWebDAVConnection = async () => {
  log.log(logDir, "testWebDAVConnection()");
  try {
    return await client.testConnection();
  } catch (error) {
    log.error(logDir, "testWebDAVConnection()", error.reason || error.message);
    return false;
  }
};
