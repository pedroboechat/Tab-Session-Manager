import log from "loglevel";
import { getWebDAVCredentials } from "./webdavAuth";
import { sliceTextByBytes } from "../common/sliceTextByBytes";

const logDir = "background/webdavAPIs";

// WebDAV XML namespaces
const DAV_NAMESPACE = "DAV:";
const CUSTOM_NAMESPACE = "http://tab-session-manager/webdav/";

/**
 * Parse WebDAV XML response
 */
const parseXMLResponse = async (xmlText) => {
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(xmlText, "text/xml");
  
  // Check for parsing errors
  const parserError = xmlDoc.querySelector("parsererror");
  if (parserError) {
    throw new Error("XML parsing error");
  }
  
  return xmlDoc;
};

/**
 * Extract files from WebDAV PROPFIND response
 */
const extractFilesFromPropfind = (xmlDoc, basePath) => {
  const files = [];
  const responses = xmlDoc.querySelectorAll("response");
  
  responses.forEach(response => {
    const href = response.querySelector("href")?.textContent || "";
    const displayName = response.querySelector("displayname")?.textContent || "";
    const lastModified = response.querySelector("getlastmodified")?.textContent || "";
    const contentType = response.querySelector("getcontenttype")?.textContent || "";
    const contentLength = response.querySelector("getcontentlength")?.textContent || "0";
    
    // Skip directories and parent directory
    if (href.endsWith("/") || href === basePath) return;
    
    // Extract custom properties for session metadata
    const customProps = {};
    const customPropElements = response.querySelectorAll(`propstat prop > *`);
    customPropElements.forEach(prop => {
      const propName = prop.tagName.split(":").pop();
      // Check if this is a custom property from our namespace
      if (prop.namespaceURI === CUSTOM_NAMESPACE) {
        customProps[propName] = prop.textContent;
      }
    });
    
    // Only include JSON files
    if (!href.endsWith(".json")) return;
    
    const fileName = displayName || href.split("/").pop();
    const sessionId = customProps.id || fileName.replace('.json', '');
    
    files.push({
      id: sessionId,  // Add id property for sync logic compatibility
      name: sessionId,  // Use session ID without .json extension to match session.id
      fileName: fileName,  // Keep the actual filename for file operations
      href: href,
      lastModified: lastModified,
      contentType: contentType,
      size: parseInt(contentLength) || 0,
      appProperties: {
        lastEditedTime: parseInt(customProps.lastEditedTime) || Date.parse(lastModified) || 0,
        tag: customProps.tag ? customProps.tag.split(",") : [],
        tabsNumber: parseInt(customProps.tabsNumber) || 0,
        windowsNumber: parseInt(customProps.windowsNumber) || 0,
        id: sessionId
      }
    });
  });
  
  return files;
};

/**
 * Make WebDAV request with authentication
 */
const makeWebDAVRequest = async (url, method, headers = {}, body = null) => {
  const credentials = getWebDAVCredentials();
  if (!credentials.serverUrl || !credentials.username || !credentials.password) {
    throw new Error("WebDAV credentials not configured");
  }
  
  const authHeader = "Basic " + btoa(`${credentials.username}:${credentials.password}`);
  const fullUrl = credentials.serverUrl.replace(/\/$/, "") + url;
  
  const requestHeaders = {
    ...headers,
    "Authorization": authHeader,
    "User-Agent": "TabSessionManager/1.0"
  };
  
  // Add Content-Type for PUT requests
  if (method === "PUT" && body) {
    requestHeaders["Content-Type"] = "application/json";
  }
  
  try {
    const response = await fetch(fullUrl, {
      method: method,
      headers: requestHeaders,
      body: body
    });
    
    if (!response.ok) {
      throw new Error(`WebDAV request failed: ${response.status} ${response.statusText}`);
    }
    
    return response;
  } catch (error) {
    log.error(logDir, `makeWebDAVRequest() ${method} ${url}`, error);
    throw error;
  }
};

/**
 * List files from WebDAV server
 */
export const listFiles = async () => {
  log.log(logDir, "listFiles()");
  
  try {
    const response = await makeWebDAVRequest("/", "PROPFIND", {
      "Depth": "1",
      "Content-Type": "application/xml"
    });
    
    const xmlText = await response.text();
    const xmlDoc = await parseXMLResponse(xmlText);
    
    const files = extractFilesFromPropfind(xmlDoc, "/");
    
    log.log(logDir, "=>listFiles()", files);
    return files;
  } catch (error) {
    log.error(logDir, "listFiles()", error);
    throw new Error("Failed to list WebDAV files");
  }
};

/**
 * Upload session to WebDAV server
 */
export const uploadSession = async (session, fileId = "") => {
  log.log(logDir, "uploadSession()", session, fileId);
  
  try {
    const sessionData = JSON.stringify(session);
    // Ensure we have the .json extension
    const fileName = fileId 
      ? (fileId.endsWith('.json') ? fileId : `${fileId}.json`)
      : `${session.id}.json`;
    
    // Create custom properties XML for metadata
    const metadataXML = `
      <propertyupdate xmlns="${DAV_NAMESPACE}" xmlns:tsm="${CUSTOM_NAMESPACE}">
        <set>
          <prop>
            <tsm:lastEditedTime>${session.lastEditedTime}</tsm:lastEditedTime>
            <tsm:tag>${sliceTextByBytes(session.tag.join(","), 115)}</tsm:tag>
            <tsm:tabsNumber>${session.tabsNumber}</tsm:tabsNumber>
            <tsm:windowsNumber>${session.windowsNumber}</tsm:windowsNumber>
            <tsm:id>${session.id}</tsm:id>
            <tsm:name>${sliceTextByBytes(session.name, 115)}</tsm:name>
            <tsm:date>${session.date}</tsm:date>
          </prop>
        </set>
      </propertyupdate>
    `;
    
    // Upload the session file
    await makeWebDAVRequest(`/${fileName}`, "PUT", {}, sessionData);
    
    // Set custom properties for metadata
    try {
      await makeWebDAVRequest(`/${fileName}`, "PROPPATCH", {
        "Content-Type": "application/xml"
      }, metadataXML);
    } catch (propError) {
      log.warn(logDir, "Failed to set custom properties", propError);
      // Continue even if property setting fails
    }
    
    log.log(logDir, "=>uploadSession() completed");
  } catch (error) {
    log.error(logDir, "uploadSession()", error);
    throw new Error("Failed to upload session to WebDAV");
  }
};

/**
 * Download file from WebDAV server
 */
export const downloadFile = async (fileId) => {
  log.log(logDir, "downloadFile()", fileId);
  
  try {
    // Ensure we have the .json extension
    const fileName = fileId.endsWith('.json') ? fileId : `${fileId}.json`;
    const response = await makeWebDAVRequest(`/${fileName}`, "GET");
    const sessionData = await response.json();
    
    log.log(logDir, "=>downloadFile()", sessionData);
    return sessionData;
  } catch (error) {
    log.error(logDir, "downloadFile()", error);
    throw new Error("Failed to download file from WebDAV");
  }
};

/**
 * Delete file from WebDAV server
 */
export const deleteFile = async (fileId) => {
  log.log(logDir, "deleteFile()", fileId);
  
  try {
    // Ensure we have the .json extension
    const fileName = fileId.endsWith('.json') ? fileId : `${fileId}.json`;
    await makeWebDAVRequest(`/${fileName}`, "DELETE");
    log.log(logDir, "=>deleteFile() completed");
  } catch (error) {
    log.error(logDir, "deleteFile()", error);
    throw new Error("Failed to delete file from WebDAV");
  }
};

/**
 * Delete all session files from WebDAV server
 */
export const deleteAllFiles = async () => {
  log.log(logDir, "deleteAllFiles()");
  
  try {
    const files = await listFiles();
    for (const file of files) {
      // Use file.id which is the session ID without .json extension
      await deleteFile(file.id);
    }
    log.log(logDir, "=>deleteAllFiles() completed");
  } catch (error) {
    log.error(logDir, "deleteAllFiles()", error);
    throw new Error("Failed to delete all files from WebDAV");
  }
};

/**
 * Test WebDAV connection
 */
export const testWebDAVConnection = async () => {
  log.log(logDir, "testWebDAVConnection()");
  
  try {
    const response = await makeWebDAVRequest("/", "PROPFIND", {
      "Depth": "0"
    });
    
    return response.ok;
  } catch (error) {
    log.error(logDir, "testWebDAVConnection()", error);
    return false;
  }
};
