/**
 * Injectable WebDAV client.
 *
 * Every network, parser, credential, and clock dependency is supplied by the
 * caller so the security-sensitive identity and metadata rules can be tested
 * without a browser. The background module (`webdavAPIs.js`) is the singleton
 * adapter that injects `fetch` and the native/offscreen PROPFIND parser.
 */
import { encodeBasicAuth } from "./webdavAuthHeader.js";
import { assertSafeXMLText } from "./webdavXml.js";
import { isValidTSMSession } from "./sessionValidation.js";
import { sliceTextByBytes } from "./sliceTextByBytes.js";

export const PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:tsm="http://tab-session-manager/webdav/"><d:prop><d:resourcetype/><d:displayname/><d:getlastmodified/><d:getcontentlength/><d:getcontenttype/><tsm:lastEditedTime/><tsm:tag/><tsm:tabsNumber/><tsm:windowsNumber/><tsm:id/><tsm:name/><tsm:date/></d:prop></d:propfind>';

export const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_BASENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const ENCODED_SEPARATOR = /%(?:2e|2f|5c)/i;

const PROPFIND_ACCEPTED = new Set([200, 207]);

export class WebDAVClientError extends Error {
  constructor(reason, { status = null } = {}) {
    super(reason);
    this.name = "WebDAVClientError";
    this.reason = reason;
    this.code = reason;
    this.status = status;
  }
}

const getStatus = response => {
  const status = Number(response && response.status);
  return Number.isFinite(status) ? status : 0;
};

const isOk = response => {
  const status = getStatus(response);
  return status >= 200 && status < 300;
};

const getHeader = (response, name) => {
  const headers = response && response.headers;
  if (!headers) return null;
  if (typeof headers.get === "function") {
    const value = headers.get(name);
    if (value !== undefined && value !== null) return value;
    return headers.get(name.toLowerCase());
  }
  return headers[name] ?? headers[name.toLowerCase()] ?? null;
};

const getFailureReason = status => {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 404) return "not_found";
  if (status >= 500) return "server_error";
  return "request_failed";
};

const isUuid = value => typeof value === "string" && UUID_PATTERN.test(value.trim());

const safeDecode = value => {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
};

const hasTraversalSegment = value =>
  value
    .split(/[?#]/)[0]
    .replace(/\\/g, "/")
    .split("/")
    .some(segment => segment === "..");

const isUnsafeHref = href => {
  if (typeof href !== "string" || href === "") return true;
  if (CONTROL_CHARS.test(href)) return true;

  const decoded = safeDecode(href);
  if (decoded === null) return true;

  for (const candidate of [href, decoded]) {
    if (ENCODED_SEPARATOR.test(candidate)) return true;
    if (hasTraversalSegment(candidate)) return true;
  }
  return false;
};

const stripJsonExtension = fileName => fileName.replace(/\.json$/i, "");

const isSafeJsonBasename = value => {
  if (typeof value !== "string") return false;
  if (value.length === 0 || CONTROL_CHARS.test(value)) return false;
  if (value.includes("/") || value.includes("\\") || value.includes("..")) return false;
  if (ENCODED_SEPARATOR.test(value)) return false;
  if (!SAFE_BASENAME.test(value)) return false;
  if (!/\.json$/i.test(value)) return false;
  return safeDecode(value) === value;
};

const getFileIdentity = record => {
  if (!record || typeof record !== "object") return null;
  if (record.href !== undefined && record.href !== null && isUnsafeHref(record.href)) {
    return null;
  }

  const fileName = record.fileName || record.id;
  if (!isSafeJsonBasename(fileName)) return null;

  const customId =
    typeof record.customId === "string"
      ? record.customId
      : record.appProperties && typeof record.appProperties.id === "string"
        ? record.appProperties.id
        : null;
  const fileStem = stripJsonExtension(fileName);
  const sessionId = isUuid(customId) ? customId.trim() : isUuid(fileStem) ? fileStem : null;
  if (sessionId === null) return null;

  return { fileName, sessionId };
};

const toStringArray = tag => {
  if (Array.isArray(tag)) return tag.filter(value => typeof value === "string");
  if (typeof tag === "string" && tag !== "") return tag.split(",").filter(value => value !== "");
  return [];
};

const toFiniteNumber = value => (typeof value === "number" && Number.isFinite(value) ? value : 0);

const normalizeAppProperties = (source, sessionId) => {
  const appProperties = source && typeof source === "object" ? source : {};
  return {
    lastEditedTime: toFiniteNumber(appProperties.lastEditedTime),
    tag: toStringArray(appProperties.tag),
    tabsNumber: toFiniteNumber(appProperties.tabsNumber),
    windowsNumber: toFiniteNumber(appProperties.windowsNumber),
    id: sessionId,
    name: typeof appProperties.name === "string" ? appProperties.name : "",
    date: typeof appProperties.date === "string" ? appProperties.date : ""
  };
};

const appPropertiesFromSession = (session, sessionId) => ({
  lastEditedTime: toFiniteNumber(session.lastEditedTime),
  tag: toStringArray(session.tag),
  tabsNumber: toFiniteNumber(session.tabsNumber),
  windowsNumber: toFiniteNumber(session.windowsNumber),
  id: sessionId,
  name: typeof session.name === "string" ? session.name : "",
  date: typeof session.date === "string" ? session.date : ""
});

const escapeXmlText = value =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

const buildProppatchBody = session => {
  const tag = sliceTextByBytes(session.tag.join(","), 115);
  const name = sliceTextByBytes(session.name, 115);
  return `<?xml version="1.0" encoding="utf-8"?><d:propertyupdate xmlns:d="DAV:" xmlns:tsm="http://tab-session-manager/webdav/"><d:set><d:prop><tsm:lastEditedTime>${escapeXmlText(session.lastEditedTime)}</tsm:lastEditedTime><tsm:tag>${escapeXmlText(tag)}</tsm:tag><tsm:tabsNumber>${escapeXmlText(session.tabsNumber)}</tsm:tabsNumber><tsm:windowsNumber>${escapeXmlText(session.windowsNumber)}</tsm:windowsNumber><tsm:id>${escapeXmlText(session.id)}</tsm:id><tsm:name>${escapeXmlText(name)}</tsm:name><tsm:date>${escapeXmlText(session.date)}</tsm:date></d:prop></d:set></d:propertyupdate>`;
};

const resolveJsonFileName = (fileId, session) => {
  const base = typeof fileId === "string" && fileId !== "" ? fileId : session && session.id;
  if (typeof base !== "string" || base === "") {
    throw new WebDAVClientError("invalid_filename");
  }
  const fileName = /\.json$/i.test(base) ? base : `${base}.json`;
  if (!isSafeJsonBasename(fileName)) {
    throw new WebDAVClientError("invalid_filename");
  }
  return fileName;
};

const getTextByteLength = text => new TextEncoder().encode(text).length;

const readTextWithLimit = async response => {
  const contentLength = Number(getHeader(response, "content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
    throw new WebDAVClientError("response_too_large", { status: getStatus(response) });
  }
  const text = await response.text();
  if (typeof text !== "string") {
    throw new WebDAVClientError("invalid_response", { status: getStatus(response) });
  }
  if (getTextByteLength(text) > MAX_RESPONSE_BYTES) {
    throw new WebDAVClientError("response_too_large", { status: getStatus(response) });
  }
  return text;
};

const getListFailure = reason => ({ ok: false, complete: false, files: [], reason });

const parseJson = text => {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
};

/**
 * Create a WebDAV client.
 *
 * @param {Object} deps
 * @param {Function} deps.fetchImpl fetch-compatible implementation
 * @param {() => {serverUrl: string, username: string, password: string}} deps.getCredentials
 * @param {(xmlText: string) => Promise<Array<Object>>|Array<Object>} deps.parsePropfind
 * @param {() => number} [deps.now]
 */
export const createWebDAVClient = ({
  fetchImpl,
  getCredentials,
  parsePropfind,
  now = () => Date.now()
} = {}) => {
  if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function");
  if (typeof getCredentials !== "function") {
    throw new TypeError("getCredentials must be a function");
  }
  if (typeof parsePropfind !== "function") {
    throw new TypeError("parsePropfind must be a function");
  }

  const getBaseUrl = () => {
    const credentials = getCredentials() || {};
    const serverUrl = typeof credentials.serverUrl === "string" ? credentials.serverUrl : "";
    if (serverUrl === "") {
      throw new WebDAVClientError("not_configured");
    }
    return serverUrl.endsWith("/") ? serverUrl : `${serverUrl}/`;
  };

  const getAuthHeader = () => {
    const credentials = getCredentials() || {};
    try {
      return encodeBasicAuth(credentials.username || "", credentials.password || "");
    } catch {
      throw new WebDAVClientError("invalid_credentials");
    }
  };

  const buildUrl = fileName => {
    const base = getBaseUrl();
    if (fileName === undefined) return base;
    return `${base}${encodeURIComponent(fileName)}`;
  };

  const request = async (fileName, init) => {
    try {
      return await fetchImpl(buildUrl(fileName), {
        ...init,
        headers: {
          ...init.headers,
          Authorization: getAuthHeader(),
          "User-Agent": "TabSessionManager/1.0"
        }
      });
    } catch (error) {
      if (error instanceof WebDAVClientError) throw error;
      throw new WebDAVClientError("request_failed");
    }
  };

  const fetchSessionMetadata = async fileName => {
    let response;
    try {
      response = await request(fileName, { method: "GET" });
    } catch {
      return { status: "failed" };
    }
    if (!isOk(response)) return { status: "failed" };

    let text;
    try {
      text = await readTextWithLimit(response);
    } catch {
      return { status: "failed" };
    }

    const parsed = parseJson(text);
    if (!parsed.ok) return { status: "not_tsm" };
    if (!isValidTSMSession(parsed.value)) return { status: "not_tsm" };
    return { status: "ok", session: parsed.value };
  };

  const listFiles = async () => {
    let response;
    try {
      response = await request(undefined, {
        method: "PROPFIND",
        headers: {
          Depth: "1",
          "Content-Type": "application/xml"
        },
        body: PROPFIND_BODY
      });
    } catch (error) {
      return getListFailure(error instanceof WebDAVClientError ? error.reason : "request_failed");
    }

    const status = getStatus(response);
    if (!PROPFIND_ACCEPTED.has(status)) {
      return getListFailure(getFailureReason(status));
    }

    let records;
    try {
      const xmlText = await readTextWithLimit(response);
      assertSafeXMLText(xmlText);
      records = await parsePropfind(xmlText);
    } catch (error) {
      const reason =
        error instanceof WebDAVClientError
          ? error.reason
          : /DOCTYPE|ENTITY/i.test(String(error && error.message))
            ? "unsafe_xml"
            : "malformed_xml";
      return getListFailure(reason);
    }

    if (!Array.isArray(records)) return getListFailure("malformed_xml");

    const metadataCache = new Map();
    const files = [];
    let hasMetadataUnknown = false;

    for (const record of records) {
      const identity = getFileIdentity(record);
      if (!identity) continue;

      let metadataKnown = record.hasCustomMetadata === true;
      let appProperties = normalizeAppProperties(record.appProperties, identity.sessionId);

      if (!metadataKnown) {
        if (!metadataCache.has(identity.fileName)) {
          metadataCache.set(identity.fileName, fetchSessionMetadata(identity.fileName));
        }
        const fallback = await metadataCache.get(identity.fileName);
        if (fallback.status === "not_tsm") continue;
        if (fallback.status === "ok") {
          metadataKnown = true;
          appProperties = appPropertiesFromSession(fallback.session, identity.sessionId);
        }
      }

      const metadataUnknown = !metadataKnown;
      if (metadataUnknown) hasMetadataUnknown = true;

      files.push({
        id: identity.fileName,
        name: identity.sessionId,
        fileName: identity.fileName,
        href: typeof record.href === "string" ? record.href : "",
        displayName:
          typeof record.displayName === "string" ? record.displayName : identity.fileName,
        lastModified: typeof record.lastModified === "string" ? record.lastModified : "",
        contentType: typeof record.contentType === "string" ? record.contentType : "",
        size: toFiniteNumber(record.size),
        metadataUnknown,
        appProperties: metadataUnknown ? null : appProperties
      });
    }

    return {
      ok: true,
      complete: !hasMetadataUnknown,
      files,
      reason: hasMetadataUnknown ? "metadata_unknown" : null
    };
  };

  const uploadSession = async (session, fileId = "") => {
    const fileName = resolveJsonFileName(fileId, session);
    const body = JSON.stringify(session);

    let response;
    try {
      response = await request(fileName, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body
      });
    } catch (error) {
      throw error instanceof WebDAVClientError ? error : new WebDAVClientError("request_failed");
    }
    if (!isOk(response)) {
      throw new WebDAVClientError(getFailureReason(getStatus(response)), {
        status: getStatus(response)
      });
    }

    let propertiesSet = false;
    try {
      const proppatch = await request(fileName, {
        method: "PROPPATCH",
        headers: { "Content-Type": "application/xml" },
        body: buildProppatchBody(session)
      });
      propertiesSet = isOk(proppatch);
    } catch {
      propertiesSet = false;
    }

    return { ok: true, propertiesSet };
  };

  const downloadFile = async fileId => {
    const fileName = resolveJsonFileName(fileId);
    let response;
    try {
      response = await request(fileName, { method: "GET" });
    } catch (error) {
      throw error instanceof WebDAVClientError ? error : new WebDAVClientError("request_failed");
    }
    if (!isOk(response)) {
      throw new WebDAVClientError(getFailureReason(getStatus(response)), {
        status: getStatus(response)
      });
    }

    let text;
    try {
      text = await readTextWithLimit(response);
    } catch (error) {
      throw error instanceof WebDAVClientError
        ? error
        : new WebDAVClientError("invalid_response", { status: getStatus(response) });
    }

    const parsed = parseJson(text);
    if (!parsed.ok) {
      throw new WebDAVClientError("invalid_payload", { status: getStatus(response) });
    }
    if (!isValidTSMSession(parsed.value)) {
      throw new WebDAVClientError("invalid_payload", { status: getStatus(response) });
    }
    return parsed.value;
  };

  const deleteFile = async fileId => {
    const fileName = resolveJsonFileName(fileId);
    let response;
    try {
      response = await request(fileName, { method: "DELETE" });
    } catch (error) {
      throw error instanceof WebDAVClientError ? error : new WebDAVClientError("request_failed");
    }

    const status = getStatus(response);
    if (status === 404) return { ok: true, alreadyDeleted: true };
    if (!isOk(response)) {
      throw new WebDAVClientError(getFailureReason(status), { status });
    }
    return { ok: true, alreadyDeleted: false };
  };

  const testConnection = async () => {
    try {
      const response = await request(undefined, {
        method: "PROPFIND",
        headers: {
          Depth: "0",
          "Content-Type": "application/xml"
        },
        body: PROPFIND_BODY
      });
      return PROPFIND_ACCEPTED.has(getStatus(response));
    } catch {
      return false;
    }
  };

  void now;

  return {
    listFiles,
    uploadSession,
    downloadFile,
    deleteFile,
    testConnection
  };
};
