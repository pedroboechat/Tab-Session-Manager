import test from "node:test";
import assert from "node:assert/strict";

import { PROVIDER_TYPES } from "../../src/common/providerMeta.js";
import {
  ProviderDispatchError,
  createProviderDispatch
} from "../../src/common/providerDispatch.js";

const createFakeProviderAPIs = () => {
  const calls = [];
  const makeAPI = provider => ({
    listFiles: async () => {
      calls.push([provider, "listFiles"]);
      return [{ id: `${provider}-file` }];
    },
    uploadSession: async (session, fileId) => {
      calls.push([provider, "uploadSession", session.id, fileId]);
      return "uploaded";
    },
    downloadFile: async fileId => {
      calls.push([provider, "downloadFile", fileId]);
      return { id: fileId };
    },
    deleteFile: async fileId => {
      calls.push([provider, "deleteFile", fileId]);
      return "deleted";
    }
  });

  return {
    calls,
    apis: {
      [PROVIDER_TYPES.GOOGLE_DRIVE]: makeAPI(PROVIDER_TYPES.GOOGLE_DRIVE),
      [PROVIDER_TYPES.WEBDAV]: makeAPI(PROVIDER_TYPES.WEBDAV)
    }
  };
};

test("listFiles returns the typed list shape for both providers", async () => {
  const { apis } = createFakeProviderAPIs();
  const dispatch = createProviderDispatch(apis);

  assert.deepEqual(await dispatch.listFiles(PROVIDER_TYPES.GOOGLE_DRIVE), {
    ok: true,
    complete: true,
    files: [{ id: "google_drive-file" }],
    reason: null
  });
  assert.deepEqual(await dispatch.listFiles(PROVIDER_TYPES.WEBDAV), {
    ok: true,
    complete: true,
    files: [{ id: "webdav-file" }],
    reason: null
  });
});

test("operations only reach the explicitly requested provider", async () => {
  const { apis, calls } = createFakeProviderAPIs();
  const dispatch = createProviderDispatch(apis);

  await dispatch.uploadSession(PROVIDER_TYPES.GOOGLE_DRIVE, { id: "session-1" });
  await dispatch.downloadFile(PROVIDER_TYPES.GOOGLE_DRIVE, "google-file");
  await dispatch.deleteFile(PROVIDER_TYPES.GOOGLE_DRIVE, "google-file");

  assert.deepEqual(calls, [
    [PROVIDER_TYPES.GOOGLE_DRIVE, "uploadSession", "session-1", ""],
    [PROVIDER_TYPES.GOOGLE_DRIVE, "downloadFile", "google-file"],
    [PROVIDER_TYPES.GOOGLE_DRIVE, "deleteFile", "google-file"]
  ]);
  assert.equal(
    calls.some(([provider]) => provider === PROVIDER_TYPES.WEBDAV),
    false
  );
});

test("none is a typed failure for lists and a typed error for operations", async () => {
  const { apis, calls } = createFakeProviderAPIs();
  const dispatch = createProviderDispatch(apis);

  assert.deepEqual(await dispatch.listFiles(PROVIDER_TYPES.NONE), {
    ok: false,
    complete: false,
    files: [],
    reason: "no_provider"
  });

  for (const operation of [
    () => dispatch.uploadSession(PROVIDER_TYPES.NONE, { id: "s" }),
    () => dispatch.downloadFile(PROVIDER_TYPES.NONE, "f"),
    () => dispatch.deleteFile(PROVIDER_TYPES.NONE, "f")
  ]) {
    await assert.rejects(operation, error => {
      assert.equal(error instanceof ProviderDispatchError, true);
      assert.equal(error.code, "no_provider");
      assert.equal(error.provider, PROVIDER_TYPES.NONE);
      return true;
    });
  }
  assert.deepEqual(calls, []);
});

test("unknown providers never fall through and never call an API", async () => {
  const { apis, calls } = createFakeProviderAPIs();
  const dispatch = createProviderDispatch(apis);

  assert.deepEqual(await dispatch.listFiles("dropbox"), {
    ok: false,
    complete: false,
    files: [],
    reason: "unsupported_provider"
  });
  await assert.rejects(
    dispatch.deleteFile("dropbox", "f"),
    error => error.code === "unsupported_provider"
  );
  assert.deepEqual(calls, []);
});

test("a provider list exception becomes a typed failure", async () => {
  const dispatch = createProviderDispatch({
    [PROVIDER_TYPES.WEBDAV]: {
      listFiles: async () => {
        throw new Error("server unavailable");
      }
    }
  });

  assert.deepEqual(await dispatch.listFiles(PROVIDER_TYPES.WEBDAV), {
    ok: false,
    complete: false,
    files: [],
    reason: "list_failed"
  });
});

test("already typed provider results pass through normalization", async () => {
  const dispatch = createProviderDispatch({
    [PROVIDER_TYPES.GOOGLE_DRIVE]: {
      listFiles: async () => ({
        ok: true,
        complete: false,
        files: [{ id: "partial" }],
        reason: null
      })
    }
  });

  assert.deepEqual(await dispatch.listFiles(PROVIDER_TYPES.GOOGLE_DRIVE), {
    ok: true,
    complete: false,
    files: [{ id: "partial" }],
    reason: null
  });
});
