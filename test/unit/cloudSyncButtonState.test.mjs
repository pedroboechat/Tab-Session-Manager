import test from "node:test";
import assert from "node:assert/strict";

import {
  getActiveProviderStatus,
  getProviderStatus,
  nextProviderStatus,
  updateProviderStatus
} from "../../src/common/cloudSyncButtonState.js";
import { PROVIDER_TYPES } from "../../src/common/providerMeta.js";

const deepFreeze = value => {
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
};

test("getProviderStatus defaults to Google Drive with no provider signed in", () => {
  const status = getProviderStatus({});
  assert.equal(status.activeProvider, PROVIDER_TYPES.GOOGLE_DRIVE);
  assert.deepEqual(status.providers[PROVIDER_TYPES.GOOGLE_DRIVE], {
    signedIn: false,
    email: null
  });
  assert.deepEqual(status.providers[PROVIDER_TYPES.WEBDAV], {
    signedIn: false,
    serverUrl: null,
    username: null
  });
});

test("getProviderStatus reports each provider independently", () => {
  const status = getProviderStatus({
    cloudProvider: PROVIDER_TYPES.WEBDAV,
    signedInEmail: "user@example.com",
    webdavSignedIn: true,
    webdavServerUrl: "https://dav.example.com/remote.php/dav/",
    webdavUsername: "alice"
  });

  assert.equal(status.activeProvider, PROVIDER_TYPES.WEBDAV);
  assert.deepEqual(status.providers[PROVIDER_TYPES.GOOGLE_DRIVE], {
    signedIn: true,
    email: "user@example.com"
  });
  assert.deepEqual(status.providers[PROVIDER_TYPES.WEBDAV], {
    signedIn: true,
    serverUrl: "https://dav.example.com/remote.php/dav/",
    username: "alice"
  });
});

test("getProviderStatus requires both the WebDAV flag and a server URL", () => {
  const noUrl = getProviderStatus({ webdavSignedIn: true });
  assert.equal(noUrl.providers[PROVIDER_TYPES.WEBDAV].signedIn, false);

  const noFlag = getProviderStatus({ webdavServerUrl: "https://dav.example.com/" });
  assert.equal(noFlag.providers[PROVIDER_TYPES.WEBDAV].signedIn, false);
});

test("nextProviderStatus keeps every provider status when switching", () => {
  const initial = getProviderStatus({
    cloudProvider: PROVIDER_TYPES.GOOGLE_DRIVE,
    signedInEmail: "user@example.com",
    webdavSignedIn: true,
    webdavServerUrl: "https://dav.example.com/",
    webdavUsername: "alice"
  });
  deepFreeze(initial);

  const switched = nextProviderStatus(initial, PROVIDER_TYPES.WEBDAV);

  assert.equal(switched.activeProvider, PROVIDER_TYPES.WEBDAV);
  assert.deepEqual(switched.providers, initial.providers);
  assert.deepEqual(initial.providers[PROVIDER_TYPES.GOOGLE_DRIVE], {
    signedIn: true,
    email: "user@example.com"
  });

  const back = nextProviderStatus(switched, PROVIDER_TYPES.GOOGLE_DRIVE);
  assert.equal(back.activeProvider, PROVIDER_TYPES.GOOGLE_DRIVE);
  assert.deepEqual(back.providers, initial.providers);
});

test("nextProviderStatus accepts an object and ignores unknown providers", () => {
  const initial = getProviderStatus({ cloudProvider: PROVIDER_TYPES.WEBDAV });

  const viaObject = nextProviderStatus(initial, { provider: PROVIDER_TYPES.GOOGLE_DRIVE });
  assert.equal(viaObject.activeProvider, PROVIDER_TYPES.GOOGLE_DRIVE);

  const unknown = nextProviderStatus(initial, "dropbox");
  assert.equal(unknown.activeProvider, PROVIDER_TYPES.WEBDAV);

  const none = nextProviderStatus(initial, PROVIDER_TYPES.NONE);
  assert.equal(none.activeProvider, PROVIDER_TYPES.WEBDAV);
});

test("nextProviderStatus normalizes an invalid current snapshot without mutating it", () => {
  const switched = nextProviderStatus(null, PROVIDER_TYPES.WEBDAV);
  assert.equal(switched.activeProvider, PROVIDER_TYPES.WEBDAV);
  assert.deepEqual(switched.providers[PROVIDER_TYPES.GOOGLE_DRIVE], {
    signedIn: false,
    email: null
  });
  assert.deepEqual(switched.providers[PROVIDER_TYPES.WEBDAV], {
    signedIn: false,
    serverUrl: null,
    username: null
  });
});

test("updateProviderStatus changes one provider and leaves the other untouched", () => {
  const initial = getProviderStatus({
    cloudProvider: PROVIDER_TYPES.GOOGLE_DRIVE,
    signedInEmail: "user@example.com"
  });
  deepFreeze(initial);

  const updated = updateProviderStatus(initial, PROVIDER_TYPES.WEBDAV, {
    signedIn: true,
    serverUrl: "https://dav.example.com/",
    username: "alice"
  });

  assert.equal(updated.activeProvider, PROVIDER_TYPES.GOOGLE_DRIVE);
  assert.deepEqual(updated.providers[PROVIDER_TYPES.GOOGLE_DRIVE], {
    signedIn: true,
    email: "user@example.com"
  });
  assert.deepEqual(updated.providers[PROVIDER_TYPES.WEBDAV], {
    signedIn: true,
    serverUrl: "https://dav.example.com/",
    username: "alice"
  });

  const signedOut = updateProviderStatus(updated, PROVIDER_TYPES.GOOGLE_DRIVE, {
    signedIn: false,
    email: null
  });
  assert.deepEqual(signedOut.providers[PROVIDER_TYPES.GOOGLE_DRIVE], {
    signedIn: false,
    email: null
  });
  assert.deepEqual(
    signedOut.providers[PROVIDER_TYPES.WEBDAV],
    updated.providers[PROVIDER_TYPES.WEBDAV]
  );
});

test("updateProviderStatus ignores unknown providers and normalizes patches", () => {
  const initial = getProviderStatus({});
  const ignored = updateProviderStatus(initial, "dropbox", { signedIn: true });
  assert.deepEqual(ignored, initial);

  const sanitized = updateProviderStatus(initial, PROVIDER_TYPES.WEBDAV, {
    signedIn: "yes",
    serverUrl: 42,
    username: ""
  });
  assert.deepEqual(sanitized.providers[PROVIDER_TYPES.WEBDAV], {
    signedIn: false,
    serverUrl: null,
    username: null
  });
});

test("getActiveProviderStatus follows the active provider only", () => {
  const googleActive = getProviderStatus({
    cloudProvider: PROVIDER_TYPES.GOOGLE_DRIVE,
    signedInEmail: "user@example.com"
  });
  assert.deepEqual(getActiveProviderStatus(googleActive), {
    signedIn: true,
    email: "user@example.com"
  });

  const webdavActive = nextProviderStatus(googleActive, PROVIDER_TYPES.WEBDAV);
  assert.deepEqual(getActiveProviderStatus(webdavActive), {
    signedIn: false,
    serverUrl: null,
    username: null
  });
});
