/**
 * Namespace-aware WebDAV PROPFIND parsing.
 *
 * This module is deliberately DOM-agnostic at its core: `mapPropfindRecords`
 * is a pure function over props already extracted from a DOM, so it can be
 * unit-tested without a DOM. `parsePropfindDocument`/`parsePropfindXml` are the
 * thin browser/offscreen adapters that walk a real Document.
 */

export const DAV_NAMESPACE = "DAV:";
export const CUSTOM_NAMESPACE = "http://tab-session-manager/webdav/";

const UNSAFE_DECLARATION = /<!\s*(DOCTYPE|ENTITY)\b/i;

/**
 * Reject XML that carries DTD/entity declarations before it ever reaches
 * `DOMParser.parseFromString`.
 * @param {string} xmlText raw response body
 * @returns {true}
 */
export const assertSafeXMLText = xmlText => {
  if (typeof xmlText !== "string") {
    throw new Error("WebDAV XML response is not a string");
  }
  if (UNSAFE_DECLARATION.test(xmlText)) {
    throw new Error("Unsafe WebDAV XML: DOCTYPE and ENTITY declarations are not allowed");
  }
  return true;
};

const getStatusCode = status => {
  if (status === undefined || status === null || status === "") return 200;
  if (typeof status === "number") return status;
  const match = String(status).match(/(\d{3})/);
  return match ? Number(match[1]) : Number.NaN;
};

const isSuccessfulStatus = status => {
  const code = getStatusCode(status);
  return Number.isFinite(code) && code >= 200 && code < 300;
};

const getPropValue = (props, namespaceURI, localName) => {
  for (const prop of props) {
    if (!prop) continue;
    if (prop.namespaceURI !== namespaceURI || prop.localName !== localName) continue;
    if (isSuccessfulStatus(prop.status)) return prop.value;
  }
  return undefined;
};

const hasSuccessfulProp = (props, namespaceURI, localName) => {
  for (const prop of props) {
    if (!prop) continue;
    if (prop.namespaceURI !== namespaceURI || prop.localName !== localName) continue;
    if (isSuccessfulStatus(prop.status)) return true;
  }
  return false;
};

const decodeHref = href => {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
};

const normalizeHref = href => {
  if (typeof href !== "string") return "";
  return decodeHref(href.trim().replace(/\\/g, "/"));
};

const getFileNameFromHref = href => {
  const path = href.split(/[?#]/)[0].replace(/\/+$/, "");
  if (path === "") return "";
  const segments = path.split("/");
  return segments[segments.length - 1] || "";
};

const isCollection = (props, href) => {
  if (href.endsWith("/")) return true;
  const resourceType = getPropValue(props, DAV_NAMESPACE, "resourcetype");
  return typeof resourceType === "string" && /collection/i.test(resourceType);
};

const parseNumber = (value, fallback = 0) => {
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const mapResponse = response => {
  const props = Array.isArray(response.props) ? response.props : [];
  const href = normalizeHref(
    response.href !== undefined && response.href !== null
      ? response.href
      : getPropValue(props, DAV_NAMESPACE, "href") || ""
  );

  if (isCollection(props, href)) return null;

  const fileName = getFileNameFromHref(href);
  if (fileName === "") return null;

  const displayName = getPropValue(props, DAV_NAMESPACE, "displayname");
  const customId = getPropValue(props, CUSTOM_NAMESPACE, "id");
  const hasCustomId =
    hasSuccessfulProp(props, CUSTOM_NAMESPACE, "id") &&
    typeof customId === "string" &&
    customId.trim() !== "";
  const sessionId = hasCustomId ? customId.trim() : fileName.replace(/\.json$/i, "");
  // A custom-property block is only usable for sync decisions when both the
  // edited time and the tag list were returned successfully. Servers without
  // dead-property support (or a 404 propstat) require a JSON fallback GET.
  const hasCustomMetadata =
    hasSuccessfulProp(props, CUSTOM_NAMESPACE, "lastEditedTime") &&
    hasSuccessfulProp(props, CUSTOM_NAMESPACE, "tag");

  const lastModified = getPropValue(props, DAV_NAMESPACE, "getlastmodified") || "";
  const contentType = getPropValue(props, DAV_NAMESPACE, "getcontenttype") || "";
  const contentLength = getPropValue(props, DAV_NAMESPACE, "getcontentlength");

  const customLastEditedTime = parseInt(
    getPropValue(props, CUSTOM_NAMESPACE, "lastEditedTime"),
    10
  );
  const parsedLastModified = Date.parse(lastModified);
  const lastEditedTime = Number.isFinite(customLastEditedTime)
    ? customLastEditedTime
    : Number.isFinite(parsedLastModified)
      ? parsedLastModified
      : 0;

  const customTag = getPropValue(props, CUSTOM_NAMESPACE, "tag");
  const tag =
    typeof customTag === "string" && customTag !== ""
      ? customTag.split(",").filter(value => value !== "")
      : [];

  const customName = getPropValue(props, CUSTOM_NAMESPACE, "name");
  const customDate = getPropValue(props, CUSTOM_NAMESPACE, "date");

  return {
    id: fileName,
    name: sessionId,
    fileName,
    href,
    displayName: typeof displayName === "string" && displayName !== "" ? displayName : fileName,
    lastModified,
    contentType,
    size: parseNumber(contentLength),
    hasCustomMetadata,
    customId: hasCustomId ? customId.trim() : null,
    appProperties: {
      lastEditedTime,
      tag,
      tabsNumber: parseNumber(getPropValue(props, CUSTOM_NAMESPACE, "tabsNumber")),
      windowsNumber: parseNumber(getPropValue(props, CUSTOM_NAMESPACE, "windowsNumber")),
      id: sessionId,
      name: typeof customName === "string" ? customName : "",
      date: typeof customDate === "string" ? customDate : ""
    }
  };
};

/**
 * Accept either grouped records (`{ href, props: [...] }`) or a flat list of
 * props (`{ href, namespaceURI, localName, value, status }`). Both normalize
 * to grouped responses so the mapping logic lives in one place.
 */
const normalizeResponseRecords = records => {
  if (!Array.isArray(records)) return [];

  const grouped = [];
  const flat = [];
  for (const record of records) {
    if (!record) continue;
    if (Array.isArray(record.props)) {
      grouped.push({
        href: typeof record.href === "string" ? record.href : "",
        props: record.props
      });
    } else if (record.namespaceURI !== undefined || record.localName !== undefined) {
      flat.push(record);
    }
  }

  if (flat.length > 0) {
    const byHref = new Map();
    for (const prop of flat) {
      const key = typeof prop.href === "string" ? prop.href : "";
      if (!byHref.has(key)) byHref.set(key, { href: key, props: [] });
      byHref.get(key).props.push(prop);
    }
    grouped.push(...byHref.values());
  }

  return grouped;
};

/**
 * Map raw namespace-qualified props to the canonical cloud file record shape.
 * Props whose propstat status is not 2xx are ignored.
 * @param {Array<{href?: string, props?: Array<{namespaceURI: string, localName: string, value: string, status?: string}>, namespaceURI?: string, localName?: string, value?: string, status?: string}>} records
 * @returns {Array<Object>}
 */
export const mapPropfindRecords = records => {
  const responses = normalizeResponseRecords(records);
  const files = [];
  for (const response of responses) {
    const file = mapResponse(response);
    if (file) files.push(file);
  }
  return files;
};

const getElementsByNamespace = (element, namespaceURI, localName) => {
  const namespaced = Array.from(element.getElementsByTagNameNS(namespaceURI, localName));
  if (namespaced.length > 0) return namespaced;
  return Array.from(element.getElementsByTagName(localName));
};

const getDirectChild = (element, namespaceURI, localName) => {
  if (!element || !element.children) return null;
  for (const child of Array.from(element.children)) {
    if (child.localName !== localName) continue;
    if (namespaceURI && child.namespaceURI && child.namespaceURI !== namespaceURI) continue;
    return child;
  }
  return null;
};

const getElementValue = element => {
  if (element.localName === "resourcetype") {
    const children = element.children ? Array.from(element.children) : [];
    if (children.length > 0) return children.map(child => child.localName).join(" ");
  }
  return element.textContent === null || element.textContent === undefined
    ? ""
    : element.textContent;
};

const extractResponseRecord = response => {
  const hrefElement = getDirectChild(response, DAV_NAMESPACE, "href");
  const href = hrefElement ? getElementValue(hrefElement) : "";
  const props = [];

  for (const propstat of getElementsByNamespace(response, DAV_NAMESPACE, "propstat")) {
    const statusElement = getDirectChild(propstat, DAV_NAMESPACE, "status");
    const status = statusElement ? getElementValue(statusElement) : undefined;
    const propElement = getDirectChild(propstat, DAV_NAMESPACE, "prop");
    if (!propElement || !propElement.children) continue;

    for (const propChild of Array.from(propElement.children)) {
      props.push({
        namespaceURI: propChild.namespaceURI,
        localName: propChild.localName,
        value: getElementValue(propChild),
        status
      });
    }
  }

  return { href, props };
};

const hasParserError = doc => {
  if (!doc || typeof doc.getElementsByTagNameNS !== "function") return true;
  const namespaced = doc.getElementsByTagNameNS("*", "parsererror");
  if (namespaced && namespaced.length > 0) return true;
  return doc.getElementsByTagName("parsererror").length > 0;
};

/**
 * Walk a real DOM Document and return the mapped file records.
 * @param {Document} doc parsed XML document
 * @returns {Array<Object>}
 */
export const parsePropfindDocument = doc => {
  if (hasParserError(doc)) {
    throw new Error("WebDAV XML parsing error");
  }
  const responses = getElementsByNamespace(doc, DAV_NAMESPACE, "response");
  return mapPropfindRecords(responses.map(extractResponseRecord));
};

/**
 * Assert safety, then parse in the current DOM context.
 * @param {string} xmlText raw response body
 * @returns {Array<Object>}
 */
export const parsePropfindXml = xmlText => {
  assertSafeXMLText(xmlText);
  if (typeof DOMParser === "undefined") {
    throw new Error("DOMParser is not available in this context");
  }
  const doc = new DOMParser().parseFromString(xmlText, "text/xml");
  return parsePropfindDocument(doc);
};
