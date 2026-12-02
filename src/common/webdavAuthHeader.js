/**
 * Pure WebDAV Basic Auth header construction.
 *
 * RFC 7617 sends the `user-id:password` pair encoded as UTF-8 bytes before
 * base64. Legacy string-based base64 throws on non-Latin-1 input, so the bytes
 * are produced with `TextEncoder` and encoded directly. No browser APIs are
 * imported.
 */

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

const bytesToBase64 = bytes => {
  let encoded = "";

  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index];
    const second = index + 1 < bytes.length ? bytes[index + 1] : 0;
    const third = index + 2 < bytes.length ? bytes[index + 2] : 0;

    encoded += BASE64_ALPHABET[first >> 2];
    encoded += BASE64_ALPHABET[((first & 0x03) << 4) | (second >> 4)];
    encoded +=
      index + 1 < bytes.length ? BASE64_ALPHABET[((second & 0x0f) << 2) | (third >> 6)] : "=";
    encoded += index + 2 < bytes.length ? BASE64_ALPHABET[third & 0x3f] : "=";
  }

  return encoded;
};

/**
 * Build an `Authorization: Basic ...` header value.
 *
 * The RFC forbids `:` in the user-id, so a username containing a colon is
 * rejected instead of being silently split by the server. Control characters
 * are rejected in both fields to prevent header injection and malformed
 * credentials.
 *
 * @param {string} username
 * @param {string} password
 * @returns {string} e.g. `Basic dXNlcjpwYXNz`
 * @throws {TypeError} when either argument is not a string
 * @throws {Error} when the username contains `:` or either field contains control characters
 */
export const encodeBasicAuth = (username, password) => {
  if (typeof username !== "string" || typeof password !== "string") {
    throw new TypeError("WebDAV username and password must be strings");
  }
  if (username.includes(":")) {
    throw new Error("WebDAV username must not contain ':'");
  }
  if (CONTROL_CHARS.test(username) || CONTROL_CHARS.test(password)) {
    throw new Error("WebDAV credentials must not contain control characters");
  }

  const bytes = new TextEncoder().encode(`${username}:${password}`);
  return `Basic ${bytesToBase64(bytes)}`;
};
