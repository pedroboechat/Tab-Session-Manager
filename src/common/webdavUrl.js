/**
 * Pure WebDAV URL helpers.
 *
 * URLs are normalized for storage without silently upgrading explicit
 * plaintext HTTP: a schemeless URL becomes HTTPS, while `http://` stays HTTP
 * and callers can surface the returned warning. This module has no browser
 * imports so both the options page and Node tests can use it.
 */

const SCHEME_WITH_AUTHORITY = /^[a-z][a-z0-9+.-]*:\/\//i;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

const parseUrl = value => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "" || CONTROL_CHARS.test(trimmed)) return null;

  const hasScheme = SCHEME_WITH_AUTHORITY.test(trimmed);
  const withProtocol = hasScheme ? trimmed : `https://${trimmed}`;

  let parsed;
  try {
    parsed = new URL(withProtocol);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.hostname === "") return null;
  return parsed;
};

/**
 * Normalize a user-entered WebDAV base URL.
 *
 * - A missing scheme becomes `https://`.
 * - An explicit `http://` scheme is preserved.
 * - Host and protocol are lowercased by the URL parser.
 * - Ports and paths are preserved; the path always ends with `/` so requests
 *   can be appended without losing the last segment.
 * - Userinfo, query strings, and fragments are dropped.
 *
 * @param {string} url
 * @returns {string} the normalized URL, or `""` when it is not a valid HTTP(S) URL
 */
export const normalizeWebDAVUrl = url => {
  const parsed = parseUrl(url);
  if (!parsed) return "";

  const pathname = parsed.pathname.endsWith("/") ? parsed.pathname : `${parsed.pathname}/`;
  return `${parsed.protocol}//${parsed.host}${pathname}`;
};

/**
 * Detect plaintext HTTP and expose a UI warning flag.
 *
 * @param {string} url
 * @returns {{isHttp: boolean, warning: boolean}}
 */
export const isHttp = url => {
  const normalized = normalizeWebDAVUrl(url);
  const insecure = normalized !== "" && normalized.startsWith("http://");
  return { isHttp: insecure, warning: insecure };
};

/**
 * Build the origin used for `permissions.request` match patterns.
 *
 * Firefox match patterns cannot contain a port, so the origin is the protocol
 * plus the hostname only. The path is intentionally omitted as well.
 *
 * @param {string} url
 * @returns {string} e.g. `https://dav.example.com`, or `""` when invalid
 */
export const getPermissionOrigin = url => {
  const parsed = parseUrl(url);
  if (!parsed) return "";
  return `${parsed.protocol}//${parsed.hostname}`;
};

/**
 * Format a WebDAV server URL for display while preserving a non-default port.
 * Invalid input is returned unchanged so the user can see what they typed.
 *
 * @param {string} url
 * @returns {string}
 */
export const formatWebDAVUrl = url => {
  if (!url) return "";

  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return url;
  }
};

/**
 * Validate a WebDAV URL. Accepts schemeless HTTP(S) input and explicit
 * `http://`/`https://`; rejects other schemes, embedded credentials, control
 * characters, and malformed input.
 *
 * @param {string} url
 * @returns {boolean}
 */
export const validateWebDAVUrl = url => {
  const parsed = parseUrl(url);
  if (!parsed) return false;
  return parsed.username === "" && parsed.password === "";
};
