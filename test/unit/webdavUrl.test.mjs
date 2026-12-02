import { test } from "node:test";
import assert from "node:assert/strict";

import {
  normalizeWebDAVUrl,
  isHttp,
  getPermissionOrigin,
  formatWebDAVUrl,
  validateWebDAVUrl
} from "../../src/common/webdavUrl.js";
import {
  ensureProviderIdentity,
  normalizeIdentityUrl
} from "../../src/common/cloudSyncStateModel.js";

// ---------------------------------------------------------------------------
// normalizeWebDAVUrl
// ---------------------------------------------------------------------------

test("normalizeWebDAVUrl adds HTTPS to a schemeless URL", () => {
  assert.equal(
    normalizeWebDAVUrl("dav.example.com/remote.php/dav"),
    "https://dav.example.com/remote.php/dav/"
  );
  assert.equal(normalizeWebDAVUrl("dav.example.com"), "https://dav.example.com/");
});

test("normalizeWebDAVUrl preserves explicit HTTP and a non-default port", () => {
  assert.equal(
    normalizeWebDAVUrl("http://dav.example.com:8080/remote.php/dav"),
    "http://dav.example.com:8080/remote.php/dav/"
  );
  assert.equal(normalizeWebDAVUrl("http://dav.example.com"), "http://dav.example.com/");
});

test("normalizeWebDAVUrl lowercases scheme/host, trims, and drops query/fragment/userinfo", () => {
  assert.equal(
    normalizeWebDAVUrl("  HTTPS://User:Secret@Example.COM:8443/dav/?token=x#frag  "),
    "https://example.com:8443/dav/"
  );
});

test("normalizeWebDAVUrl returns an empty string for invalid input", () => {
  for (const value of [
    "",
    "   ",
    null,
    undefined,
    0,
    {},
    [],
    "ftp://example.com/dav",
    "file:///tmp/dav",
    "https://",
    "https://exa mple.com"
  ]) {
    assert.equal(normalizeWebDAVUrl(value), "", `expected invalid: ${String(value)}`);
  }
});

// ---------------------------------------------------------------------------
// isHttp
// ---------------------------------------------------------------------------

test("isHttp reports explicit HTTP with a warning flag", () => {
  assert.deepEqual(isHttp("http://dav.example.com:8080/dav"), {
    isHttp: true,
    warning: true
  });
  assert.deepEqual(isHttp("HTTP://dav.example.com/dav"), {
    isHttp: true,
    warning: true
  });
});

test("isHttp does not warn for HTTPS, including schemeless HTTPS input", () => {
  assert.deepEqual(isHttp("https://dav.example.com/dav"), {
    isHttp: false,
    warning: false
  });
  assert.deepEqual(isHttp("dav.example.com/dav"), {
    isHttp: false,
    warning: false
  });
  assert.deepEqual(isHttp(""), { isHttp: false, warning: false });
});

// ---------------------------------------------------------------------------
// getPermissionOrigin
// ---------------------------------------------------------------------------

test("getPermissionOrigin omits the port and path", () => {
  assert.equal(
    getPermissionOrigin("http://dav.example.com:8080/remote.php/dav/files/alice"),
    "http://dav.example.com"
  );
  assert.equal(
    getPermissionOrigin("https://dav.example.com:8443/remote.php/dav"),
    "https://dav.example.com"
  );
  assert.equal(
    getPermissionOrigin("dav.example.com:8080/remote.php/dav"),
    "https://dav.example.com"
  );
});

test("getPermissionOrigin keeps an IPv6 host without the port", () => {
  assert.equal(getPermissionOrigin("http://[::1]:8080/dav"), "http://[::1]");
});

test("getPermissionOrigin returns an empty string for invalid URLs", () => {
  for (const value of ["", "ftp://example.com", "https://", null]) {
    assert.equal(getPermissionOrigin(value), "");
  }
});

// ---------------------------------------------------------------------------
// formatWebDAVUrl
// ---------------------------------------------------------------------------

test("formatWebDAVUrl preserves a non-default port", () => {
  assert.equal(formatWebDAVUrl("https://host:8443/dav"), "https://host:8443/dav");
  assert.equal(
    formatWebDAVUrl("http://dav.example.com:8080/remote.php/dav/"),
    "http://dav.example.com:8080/remote.php/dav/"
  );
});

test("formatWebDAVUrl returns invalid input unchanged", () => {
  assert.equal(formatWebDAVUrl(""), "");
  assert.equal(formatWebDAVUrl("not a url"), "not a url");
});

// ---------------------------------------------------------------------------
// validateWebDAVUrl
// ---------------------------------------------------------------------------

test("validateWebDAVUrl accepts schemeless and explicit HTTP(S) URLs", () => {
  assert.equal(validateWebDAVUrl("dav.example.com/dav"), true);
  assert.equal(validateWebDAVUrl("https://dav.example.com:8443/dav"), true);
  assert.equal(validateWebDAVUrl("http://dav.example.com:8080/dav"), true);
});

test("validateWebDAVUrl rejects non-HTTP schemes, malformed input, and userinfo", () => {
  for (const value of [
    "",
    "   ",
    null,
    undefined,
    "ftp://example.com/dav",
    "file:///tmp/dav",
    "javascript:alert(1)",
    "mailto:user@example.com",
    "https://",
    "https://user:secret@example.com/dav"
  ]) {
    assert.equal(validateWebDAVUrl(value), false, `expected invalid: ${String(value)}`);
  }
});

test("validateWebDAVUrl rejects control characters", () => {
  for (const value of [
    "https://dav.example.com/\npath",
    "https://dav.example.com/\rpath",
    "https://dav.example.com/\tpath",
    "https://dav.example.com/\u0000path",
    "https://dav.example.com/\u007fpath"
  ]) {
    assert.equal(validateWebDAVUrl(value), false);
  }
});

// ---------------------------------------------------------------------------
// WebDAV identity normalization
// ---------------------------------------------------------------------------

const makeAllState = () => ({
  google_drive: {
    identity: "me@example.com",
    lastSuccessfulListAt: 7,
    syncedFiles: { googleSession: 1 },
    removedQueue: ["googleQueue"],
    hasCompletedInitialSync: true
  },
  webdav: {
    identity: "https://old.example.com|alice",
    lastSuccessfulListAt: 9,
    syncedFiles: { davSession: 2 },
    removedQueue: ["davQueue"],
    hasCompletedInitialSync: true
  }
});

const webdavIdentity = (url, username) => `${normalizeIdentityUrl(url)}|${username}`;

test("WebDAV identity normalizes a schemeless URL and retains the same state", () => {
  const allState = makeAllState();
  allState.webdav.identity = webdavIdentity("https://dav.example.com:8443/dav/", "alice");

  const next = ensureProviderIdentity(
    allState,
    "webdav",
    webdavIdentity("DAV.example.com:8443/dav", "alice")
  );

  assert.deepEqual(next.webdav, allState.webdav);
  assert.deepEqual(next.google_drive, allState.google_drive);
});

test("a changed WebDAV server resets only WebDAV state", () => {
  const allState = makeAllState();
  const next = ensureProviderIdentity(
    allState,
    "webdav",
    webdavIdentity("https://new.example.com/dav/", "alice")
  );

  assert.deepEqual(next.webdav, {
    identity: "https://new.example.com/dav|alice",
    lastSuccessfulListAt: 0,
    syncedFiles: {},
    removedQueue: [],
    hasCompletedInitialSync: false
  });
  assert.deepEqual(next.google_drive, allState.google_drive);
});

test("a changed WebDAV username resets only WebDAV state", () => {
  const allState = makeAllState();
  const next = ensureProviderIdentity(
    allState,
    "webdav",
    webdavIdentity("https://old.example.com/dav/", "bob")
  );

  assert.equal(next.webdav.identity, "https://old.example.com/dav|bob");
  assert.deepEqual(next.webdav.syncedFiles, {});
  assert.deepEqual(next.webdav.removedQueue, []);
  assert.deepEqual(next.google_drive, allState.google_drive);
});

test("identity normalization preserves ports and paths but strips trailing slashes", () => {
  assert.equal(
    normalizeIdentityUrl("http://Example.COM:8080/remote.php/dav///"),
    "http://example.com:8080/remote.php/dav"
  );
  assert.equal(
    webdavIdentity("dav.example.com/dav/", "alice"),
    "https://dav.example.com/dav|alice"
  );
});
