import test from "node:test";
import assert from "node:assert/strict";

import {
  PROVIDER_LIST,
  PROVIDER_META,
  PROVIDER_TYPES,
  createListFailure,
  getProviderLabel,
  getProviderMeta,
  isProviderType,
  normalizeListResult,
  resolveActiveProvider,
  resolveProviderSignIn
} from "../../src/common/providerMeta.js";

test("provider metadata always describes both providers", () => {
  assert.deepEqual(
    PROVIDER_LIST.map(provider => provider.type),
    [PROVIDER_TYPES.GOOGLE_DRIVE, PROVIDER_TYPES.WEBDAV]
  );
  assert.equal(PROVIDER_META[PROVIDER_TYPES.GOOGLE_DRIVE].label, "Google Drive");
  assert.equal(PROVIDER_META[PROVIDER_TYPES.WEBDAV].label, "WebDAV");
  assert.equal(getProviderLabel(PROVIDER_TYPES.GOOGLE_DRIVE), "Google Drive");
  assert.equal(getProviderLabel(PROVIDER_TYPES.WEBDAV), "WebDAV");
  assert.equal(getProviderLabel(PROVIDER_TYPES.NONE), "None");
  assert.equal(getProviderMeta(PROVIDER_TYPES.NONE), null);
  assert.equal(isProviderType(PROVIDER_TYPES.GOOGLE_DRIVE), true);
  assert.equal(isProviderType(PROVIDER_TYPES.WEBDAV), true);
  assert.equal(isProviderType(PROVIDER_TYPES.NONE), false);
});

test("active provider resolution defaults to Google and rejects unknown values", () => {
  assert.equal(resolveActiveProvider(undefined), PROVIDER_TYPES.GOOGLE_DRIVE);
  assert.equal(resolveActiveProvider(null), PROVIDER_TYPES.GOOGLE_DRIVE);
  assert.equal(resolveActiveProvider(""), PROVIDER_TYPES.GOOGLE_DRIVE);
  assert.equal(resolveActiveProvider("google_drive"), PROVIDER_TYPES.GOOGLE_DRIVE);
  assert.equal(resolveActiveProvider("webdav"), PROVIDER_TYPES.WEBDAV);
  assert.equal(resolveActiveProvider("none"), PROVIDER_TYPES.NONE);
  assert.equal(resolveActiveProvider("dropbox"), PROVIDER_TYPES.NONE);
});

test("sign-in checks are provider specific", () => {
  assert.equal(
    resolveProviderSignIn(PROVIDER_TYPES.GOOGLE_DRIVE, { signedInEmail: "a@example.com" }),
    true
  );
  assert.equal(resolveProviderSignIn(PROVIDER_TYPES.GOOGLE_DRIVE, {}), false);
  assert.equal(
    resolveProviderSignIn(PROVIDER_TYPES.WEBDAV, {
      webdavSignedIn: true,
      webdavServerUrl: "https://example.com/dav"
    }),
    true
  );
  assert.equal(resolveProviderSignIn(PROVIDER_TYPES.WEBDAV, { webdavSignedIn: true }), false);
  assert.equal(
    resolveProviderSignIn(PROVIDER_TYPES.WEBDAV, {
      webdavServerUrl: "https://example.com/dav"
    }),
    false
  );
  assert.equal(
    resolveProviderSignIn(PROVIDER_TYPES.NONE, { signedInEmail: "a@example.com" }),
    false
  );
});

test("list results normalize to the typed shape for both providers", () => {
  const googleFiles = [{ id: "google-file", name: "g" }];
  const webdavFiles = [{ id: "webdav-uuid", name: "webdav-uuid" }];

  assert.deepEqual(normalizeListResult(PROVIDER_TYPES.GOOGLE_DRIVE, googleFiles), {
    ok: true,
    complete: true,
    files: googleFiles,
    reason: null
  });
  assert.deepEqual(normalizeListResult(PROVIDER_TYPES.WEBDAV, webdavFiles), {
    ok: true,
    complete: true,
    files: webdavFiles,
    reason: null
  });
});

test("typed provider results keep completeness and failure reasons", () => {
  assert.deepEqual(
    normalizeListResult(PROVIDER_TYPES.GOOGLE_DRIVE, {
      ok: true,
      complete: false,
      files: [{ id: "a" }]
    }),
    { ok: true, complete: false, files: [{ id: "a" }], reason: null }
  );
  assert.deepEqual(
    normalizeListResult(PROVIDER_TYPES.WEBDAV, {
      ok: false,
      complete: false,
      files: [],
      reason: "http_500"
    }),
    { ok: false, complete: false, files: [], reason: "http_500" }
  );
});

test("invalid provider and malformed list results are typed failures", () => {
  assert.deepEqual(
    normalizeListResult(PROVIDER_TYPES.NONE, []),
    createListFailure("unsupported_provider")
  );
  assert.deepEqual(normalizeListResult("dropbox", []), createListFailure("unsupported_provider"));
  assert.deepEqual(
    normalizeListResult(PROVIDER_TYPES.GOOGLE_DRIVE, null),
    createListFailure("invalid_list_result")
  );
  assert.deepEqual(
    normalizeListResult(PROVIDER_TYPES.WEBDAV, { ok: true, complete: true }),
    createListFailure("invalid_list_result")
  );
  assert.equal(createListFailure("x").ok, false);
  assert.equal(createListFailure("x").complete, false);
  assert.deepEqual(createListFailure("x").files, []);
});
