import log from "loglevel";
import { refreshAccessToken } from "./cloudAuth";
import { createGoogleClient } from "../common/googleClient.js";

const logDir = "background/cloudAPIs";

const client = createGoogleClient({
  fetchImpl: (...args) => fetch(...args),
  getAccessToken: () => refreshAccessToken(),
  now: () => Date.now()
});

export const listFiles = async () => {
  log.log(logDir, "listFiles()");
  const result = await client.listFiles();
  if (!result.ok) log.error(logDir, "listFiles()", result.reason);
  return result;
};

export const uploadSession = (session, fileId = "") =>
  client.uploadSession(session, fileId).catch(error => {
    log.error(logDir, "uploadSession()", error.reason || error.message);
    throw error;
  });

export const downloadFile = fileId =>
  client.downloadFile(fileId).catch(error => {
    log.error(logDir, "downloadFile()", error.reason || error.message);
    throw error;
  });

export const deleteFile = fileId =>
  client.deleteFile(fileId).catch(error => {
    log.error(logDir, "deleteFile()", error.reason || error.message);
    throw error;
  });
