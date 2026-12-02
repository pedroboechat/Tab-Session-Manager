import test from "node:test";
import assert from "node:assert/strict";

import {
  GoogleClientError,
  createGoogleClient,
  getGoogleFailureReason
} from "../../src/common/googleClient.js";
import { createGoogleAuth } from "../../src/common/googleAuth.js";
import { createProviderDispatch } from "../../src/common/providerDispatch.js";
import { PROVIDER_TYPES } from "../../src/common/providerMeta.js";

const validSession = {
  id: "session-1",
  name: "Session",
  date: 100,
  lastEditedTime: 200,
  windows: {},
  tabsNumber: 1,
  tag: ["work"]
};

const jsonResponse = (body, { status = 200 } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body
});

const createListClient = (responses, { accessToken = "token" } = {}) => {
  const requests = [];
  const queue = [...responses];
  const client = createGoogleClient({
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      if (queue.length === 0) throw new Error("unexpected fetch");
      return queue.shift();
    },
    getAccessToken: async () => accessToken,
    now: () => 1234
  });
  return { client, requests };
};

const parseFields = url => new URL(url).searchParams.get("fields");

// ---------------------------------------------------------------------------
// listFiles
// ---------------------------------------------------------------------------

test("listFiles returns a typed failure on 401 without leaking files", async () => {
  const { client } = createListClient([
    jsonResponse({ error: { code: 401, message: "expired" } }, { status: 401 })
  ]);

  assert.deepEqual(await client.listFiles(), {
    ok: false,
    complete: false,
    files: [],
    reason: "unauthorized"
  });
});

test("listFiles returns a typed failure on 403", async () => {
  const { client } = createListClient([jsonResponse({ error: {} }, { status: 403 })]);
  const result = await client.listFiles();

  assert.equal(result.ok, false);
  assert.equal(result.complete, false);
  assert.equal(result.reason, "unauthorized");
});

test("listFiles returns a typed failure on 500", async () => {
  const { client } = createListClient([jsonResponse({}, { status: 500 })]);
  const result = await client.listFiles();

  assert.deepEqual(result, {
    ok: false,
    complete: false,
    files: [],
    reason: "server_error"
  });
});

test("listFiles treats an error body as a failure even with HTTP 200", async () => {
  const { client } = createListClient([
    jsonResponse({ error: { code: 401, message: "bad token" } })
  ]);
  const result = await client.listFiles();

  assert.equal(result.ok, false);
  assert.equal(result.reason, "unauthorized");
});

test("listFiles tolerates a missing appProperties object", async () => {
  const { client } = createListClient([jsonResponse({ files: [{ id: "f1", name: "session-1" }] })]);
  const result = await client.listFiles();

  assert.equal(result.ok, true);
  assert.equal(result.complete, true);
  assert.deepEqual(result.files[0], {
    id: "f1",
    name: "session-1",
    appProperties: { tag: [] }
  });
});

test("listFiles requests incompleteSearch and reports incomplete searches", async () => {
  const { client, requests } = createListClient([
    jsonResponse({ files: [{ id: "f1", name: "a", appProperties: {} }], incompleteSearch: true })
  ]);
  const result = await client.listFiles();

  assert.equal(parseFields(requests[0].url).includes("incompleteSearch"), true);
  assert.equal(result.ok, true);
  assert.equal(result.complete, false);
  assert.equal(result.reason, "incomplete_search");
  assert.equal(result.incompleteSearch, true);
});

test("listFiles exhausts nextPageToken across multiple pages", async () => {
  const { client, requests } = createListClient([
    jsonResponse({
      files: [{ id: "f1", name: "a", appProperties: { tag: "x,y" } }],
      nextPageToken: "page-2"
    }),
    jsonResponse({
      files: [{ id: "f2", name: "b", appProperties: { lastEditedTime: 5 } }]
    })
  ]);
  const result = await client.listFiles();

  assert.equal(requests.length, 2);
  assert.equal(new URL(requests[1].url).searchParams.get("pageToken"), "page-2");
  assert.equal(result.ok, true);
  assert.equal(result.complete, true);
  assert.deepEqual(
    result.files.map(file => file.id),
    ["f1", "f2"]
  );
  assert.deepEqual(result.files[0].appProperties.tag, ["x", "y"]);
});

test("listFiles aborts as incomplete when a later page fails", async () => {
  const { client } = createListClient([
    jsonResponse({
      files: [{ id: "f1", name: "a", appProperties: {} }],
      nextPageToken: "page-2"
    }),
    jsonResponse({ error: { code: 500 } }, { status: 500 })
  ]);
  const result = await client.listFiles();

  assert.deepEqual(result, {
    ok: false,
    complete: false,
    files: [],
    reason: "server_error"
  });
});

test("listFiles maps an access-token auth failure to unauthorized", async () => {
  const client = createGoogleClient({
    fetchImpl: async () => {
      throw new Error("should not be called");
    },
    getAccessToken: async () => {
      const error = new Error("refresh failed");
      error.reason = "unauthorized";
      throw error;
    }
  });

  assert.deepEqual(await client.listFiles(), {
    ok: false,
    complete: false,
    files: [],
    reason: "unauthorized"
  });
});

test("listFiles returns the typed successful shape", async () => {
  const { client } = createListClient([
    jsonResponse({
      files: [
        {
          id: "f1",
          name: "session-1",
          appProperties: { lastEditedTime: 200, tag: "a,b" }
        }
      ]
    })
  ]);

  assert.deepEqual(await client.listFiles(), {
    ok: true,
    complete: true,
    files: [
      {
        id: "f1",
        name: "session-1",
        appProperties: { lastEditedTime: 200, tag: ["a", "b"] }
      }
    ],
    reason: null
  });
});

test("a thrown auth failure is preserved by provider dispatch", async () => {
  const dispatch = createProviderDispatch({
    [PROVIDER_TYPES.GOOGLE_DRIVE]: {
      listFiles: async () => {
        const error = new Error("expired");
        error.code = "unauthorized";
        throw error;
      }
    }
  });

  assert.deepEqual(await dispatch.listFiles(PROVIDER_TYPES.GOOGLE_DRIVE), {
    ok: false,
    complete: false,
    files: [],
    reason: "unauthorized"
  });
});

// ---------------------------------------------------------------------------
// downloadFile / uploadSession / deleteFile
// ---------------------------------------------------------------------------

test("downloadFile returns a valid TSM session", async () => {
  const { client } = createListClient([jsonResponse(validSession)]);
  assert.deepEqual(await client.downloadFile("f1"), validSession);
});

test("downloadFile rejects invalid JSON payloads", async () => {
  const { client } = createListClient([jsonResponse({ hello: "world" })]);

  await assert.rejects(client.downloadFile("f1"), error => {
    assert.equal(error instanceof GoogleClientError, true);
    assert.equal(error.code, "invalid_payload");
    return true;
  });
});

test("downloadFile throws typed errors for 401 and 500", async () => {
  for (const [status, reason] of [
    [401, "unauthorized"],
    [500, "server_error"]
  ]) {
    const { client } = createListClient([jsonResponse({}, { status })]);
    await assert.rejects(client.downloadFile("f1"), error => {
      assert.equal(error instanceof GoogleClientError, true);
      assert.equal(error.reason, reason);
      return true;
    });
  }
});

test("downloadFile throws on an error body delivered with HTTP 200", async () => {
  const { client } = createListClient([jsonResponse({ error: { code: 403 } })]);

  await assert.rejects(client.downloadFile("f1"), error => {
    assert.equal(error.code, "unauthorized");
    return true;
  });
});

test("uploadSession throws typed errors when the response is not ok", async () => {
  const { client } = createListClient([jsonResponse({}, { status: 500 })]);

  await assert.rejects(client.uploadSession(validSession), error => {
    assert.equal(error instanceof GoogleClientError, true);
    assert.equal(error.reason, "server_error");
    return true;
  });
});

test("deleteFile treats 404 as an idempotent success", async () => {
  const { client } = createListClient([jsonResponse({}, { status: 404 })]);

  assert.deepEqual(await client.deleteFile("f1"), {
    ok: true,
    alreadyDeleted: true
  });
});

test("deleteFile throws typed errors for auth and server failures", async () => {
  for (const [status, reason] of [
    [403, "unauthorized"],
    [503, "server_error"]
  ]) {
    const { client } = createListClient([jsonResponse({}, { status })]);
    await assert.rejects(client.deleteFile("f1"), error => {
      assert.equal(error.reason, reason);
      return true;
    });
  }
});

test("getGoogleFailureReason maps statuses and error bodies", () => {
  assert.equal(getGoogleFailureReason(401), "unauthorized");
  assert.equal(getGoogleFailureReason(403), "unauthorized");
  assert.equal(getGoogleFailureReason(404), "not_found");
  assert.equal(getGoogleFailureReason(500), "server_error");
  assert.equal(getGoogleFailureReason(400, { error: { code: 401 } }), "unauthorized");
  assert.equal(getGoogleFailureReason(400, { error: { message: "bad" } }), "api_error");
  assert.equal(getGoogleFailureReason(400), "request_failed");
});

// ---------------------------------------------------------------------------
// Google auth identity reconciliation
// ---------------------------------------------------------------------------

const makeAllState = () => ({
  google_drive: {
    identity: "same@example.com",
    lastSuccessfulListAt: 50,
    syncedFiles: { "session-1": 200 },
    removedQueue: ["removed-1"],
    hasCompletedInitialSync: true
  },
  webdav: {
    identity: "https://dav.example.com|alice",
    lastSuccessfulListAt: 70,
    syncedFiles: { "session-2": 300 },
    removedQueue: [],
    hasCompletedInitialSync: true
  }
});

const createAuthFixture = ({
  settings = {},
  state = makeAllState(),
  tokenHandler = async () => jsonResponse({}),
  userinfoHandler = async () => jsonResponse({ email: "same@example.com" }),
  authCodeHandler = async () => "auth-code"
} = {}) => {
  let currentSettings = {
    signedInEmail: "same@example.com",
    accessToken: "old-access",
    refreshToken: "old-refresh",
    tokenExpiration: 0,
    ...settings
  };
  let currentState = structuredClone(state);
  const saveCalls = [];
  const authCodeCalls = [];

  const auth = createGoogleAuth({
    fetchImpl: async (url, init) => {
      if (url.includes("/oauth2/v1/userinfo")) return userinfoHandler(url);
      if (url.includes("/oauth2/v4/token")) {
        const params = JSON.parse(init.body);
        return tokenHandler(params);
      }
      if (url.includes("/revoke")) return jsonResponse({});
      throw new Error(`unexpected url ${url}`);
    },
    getAuthCode: async (email, shouldShowLogin) => {
      authCodeCalls.push({ email, shouldShowLogin });
      return authCodeHandler(email, shouldShowLogin);
    },
    getSettings: key => currentSettings[key],
    setSettings: async (key, value) => {
      currentSettings = { ...currentSettings, [key]: value };
    },
    loadState: async () => structuredClone(currentState),
    saveState: async nextState => {
      saveCalls.push(structuredClone(nextState));
      currentState = structuredClone(nextState);
    },
    getRedirectURL: () => "https://redirect.example",
    clientId: "client-id",
    clientSecret: "client-secret",
    now: () => 1000
  });

  return {
    auth,
    getSettings: key => currentSettings[key],
    getState: () => structuredClone(currentState),
    saveCalls,
    authCodeCalls
  };
};

const refreshFailureThenSuccess = () => async params => {
  if (params.grant_type === "refresh_token") {
    return jsonResponse({ error: "invalid_grant" }, { status: 401 });
  }
  return jsonResponse({
    access_token: "new-access",
    refresh_token: "new-refresh",
    expires_in: 3600
  });
};

test("silent refresh with the same email retains the Google ledger and WebDAV state", async () => {
  const fixture = createAuthFixture({
    tokenHandler: refreshFailureThenSuccess(),
    userinfoHandler: async () => jsonResponse({ email: "same@example.com" })
  });
  const before = fixture.getState();

  const accessToken = await fixture.auth.refreshAccessToken(true);

  assert.equal(accessToken, "new-access");
  assert.deepEqual(fixture.getState(), before);
  assert.equal(fixture.saveCalls.length, 1);
  assert.equal(fixture.authCodeCalls.length, 1);
});

test("silent refresh with a changed email resets only Google state", async () => {
  const fixture = createAuthFixture({
    tokenHandler: refreshFailureThenSuccess(),
    userinfoHandler: async () => jsonResponse({ email: "changed@example.com" })
  });
  const webdavBefore = structuredClone(fixture.getState().webdav);

  await fixture.auth.refreshAccessToken(true);
  const after = fixture.getState();

  assert.deepEqual(after.google_drive, {
    identity: "changed@example.com",
    lastSuccessfulListAt: 0,
    syncedFiles: {},
    removedQueue: [],
    hasCompletedInitialSync: false
  });
  assert.deepEqual(after.webdav, webdavBefore);
});

test("silent refresh keeps an auth failure when interactive fallback is unavailable", async () => {
  const fixture = createAuthFixture({
    tokenHandler: async () => jsonResponse({ error: { code: 401 } }, { status: 401 }),
    authCodeHandler: async () => {
      throw new Error("user interaction required");
    }
  });

  await assert.rejects(fixture.auth.refreshAccessToken(false), error => {
    assert.equal(error.reason, "unauthorized");
    return true;
  });
  assert.deepEqual(fixture.getState(), makeAllState());
});

test("signIn with the same email retains state and stores tokens", async () => {
  const fixture = createAuthFixture({
    tokenHandler: async () =>
      jsonResponse({
        access_token: "access",
        refresh_token: "refresh",
        expires_in: 60
      }),
    userinfoHandler: async () => jsonResponse({ email: "same@example.com" })
  });
  const before = fixture.getState();

  assert.equal(await fixture.auth.signIn(), true);
  assert.deepEqual(fixture.getState(), before);
  assert.equal(fixture.getSettings("signedInEmail"), "same@example.com");
  assert.equal(fixture.getSettings("accessToken"), "access");
  assert.equal(fixture.getSettings("tokenExpiration"), 61000);
});

test("signIn with a changed email resets Google state only", async () => {
  const fixture = createAuthFixture({
    tokenHandler: async () =>
      jsonResponse({
        access_token: "access",
        refresh_token: "refresh",
        expires_in: 60
      }),
    userinfoHandler: async () => jsonResponse({ email: "new@example.com" })
  });
  const webdavBefore = structuredClone(fixture.getState().webdav);

  assert.equal(await fixture.auth.signIn(), true);
  const after = fixture.getState();

  assert.equal(after.google_drive.identity, "new@example.com");
  assert.deepEqual(after.google_drive.syncedFiles, {});
  assert.deepEqual(after.webdav, webdavBefore);
});

test("signOut retains the Google ledger, queue, and identity", async () => {
  const fixture = createAuthFixture({});
  const before = fixture.getState();

  assert.equal(await fixture.auth.signOut(), true);
  assert.deepEqual(fixture.getState(), before);
  assert.equal(fixture.getSettings("signedInEmail"), "");
  assert.equal(fixture.getSettings("accessToken"), "");
  assert.equal(fixture.getSettings("refreshToken"), "");
});

test("getEmail never writes identity for 401, error bodies, or empty emails", async () => {
  const cases = [
    {
      handler: async () => jsonResponse({ error: { code: 401 } }, { status: 401 }),
      reason: "unauthorized"
    },
    {
      handler: async () => jsonResponse({ error: { code: 403 } }),
      reason: "unauthorized"
    },
    {
      handler: async () => jsonResponse({ email: "" }),
      reason: "invalid_email"
    },
    {
      handler: async () => jsonResponse({}),
      reason: "invalid_email"
    }
  ];

  for (const { handler, reason } of cases) {
    const fixture = createAuthFixture({ userinfoHandler: handler });
    const before = fixture.getState();

    await assert.rejects(fixture.auth.getEmail("token"), error => {
      assert.equal(error.reason, reason);
      return true;
    });
    assert.deepEqual(fixture.getState(), before);
    assert.equal(fixture.saveCalls.length, 0);
  }
});
