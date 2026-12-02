import { test } from "node:test";
import assert from "node:assert/strict";

import { createSettingsSync } from "../../src/common/settingsSync.js";

const SECRET = "super-secret-webdav-password";

const createRecorder = () => {
  const writes = [];
  const sync = createSettingsSync({
    persist: async snapshot => {
      writes.push(structuredClone(snapshot));
    }
  });
  return { sync, writes };
};

test("concurrent writes are serialized and the final snapshot keeps every key", async () => {
  const { sync, writes } = createRecorder();

  const results = await Promise.all([
    sync.set("webdavServerUrl", "http://127.0.0.1:8080/dav/"),
    sync.set("webdavUsername", "tester"),
    sync.set("webdavPassword", SECRET),
    sync.set("webdavSignedIn", true),
    sync.set("cloudProvider", "webdav")
  ]);
  assert.equal(results.length, 5);

  assert.deepEqual(sync.getSnapshot(), {
    webdavServerUrl: "http://127.0.0.1:8080/dav/",
    webdavUsername: "tester",
    webdavPassword: SECRET,
    webdavSignedIn: true,
    cloudProvider: "webdav"
  });

  // Each queued write built on the previous one, and the final on-disk write
  // contains the complete credential set.
  assert.equal(writes.length, 5);
  assert.deepEqual(writes.at(-1), sync.getSnapshot());
  assert.equal(writes.at(-1).webdavPassword, SECRET);
});

test("awaited writes persist in order and converge on the complete snapshot", async () => {
  const { sync, writes } = createRecorder();

  await sync.set("webdavServerUrl", "http://dav.example.com/");
  await sync.set("webdavUsername", "alice");
  await sync.set("webdavPassword", SECRET);

  assert.deepEqual(writes[0], { webdavServerUrl: "http://dav.example.com/" });
  assert.deepEqual(writes[1], {
    webdavServerUrl: "http://dav.example.com/",
    webdavUsername: "alice"
  });
  assert.deepEqual(writes[2], sync.getSnapshot());
  assert.equal(sync.getSnapshot().webdavPassword, SECRET);
});

test("a stale self-originated echo arriving after a newer write is ignored", async () => {
  const { sync, writes } = createRecorder();

  await sync.set("webdavServerUrl", "http://dav.example.com/");
  await sync.set("webdavUsername", "tester");
  const echoWithoutPassword = structuredClone(writes.at(-1));
  await sync.set("webdavPassword", SECRET);
  await sync.set("webdavSignedIn", true);

  // Firefox can deliver the echo of the second write last.
  const result = sync.applyChange(echoWithoutPassword);

  assert.deepEqual(result, { status: "ignored", reason: "stale-self" });
  assert.deepEqual(sync.getSnapshot(), {
    webdavServerUrl: "http://dav.example.com/",
    webdavUsername: "tester",
    webdavPassword: SECRET,
    webdavSignedIn: true
  });
  assert.equal(sync.getSnapshot().webdavPassword, SECRET);
});

test("an echo identical to the current snapshot is ignored without rolling back", async () => {
  const { sync } = createRecorder();
  await sync.set("theme", "dark");
  const currentEcho = sync.getSnapshot();

  const result = sync.applyChange(currentEcho);

  assert.deepEqual(result, { status: "ignored", reason: "current" });
  assert.deepEqual(sync.getSnapshot(), { theme: "dark" });
});

test("a newer external settings change is adopted", async () => {
  const { sync } = createRecorder();
  await sync.set("webdavUsername", "tester");

  const external = {
    webdavUsername: "tester",
    theme: "light",
    syncRemoteDeletions: true
  };
  const result = sync.applyChange(external);

  assert.deepEqual(result, { status: "applied", reason: "external" });
  assert.deepEqual(sync.getSnapshot(), external);

  // A delayed echo of an old local snapshot must not clobber the external update.
  const staleEcho = { webdavUsername: "tester" };
  assert.deepEqual(sync.applyChange(staleEcho), {
    status: "ignored",
    reason: "stale-self"
  });
  assert.deepEqual(sync.getSnapshot(), external);
});

test("change detection ignores key order differences", async () => {
  const { sync } = createRecorder();
  await sync.set("webdavServerUrl", "http://dav.example.com/");
  await sync.set("webdavUsername", "tester");

  const reorderedEcho = {
    webdavUsername: "tester",
    webdavServerUrl: "http://dav.example.com/"
  };

  assert.deepEqual(sync.applyChange(reorderedEcho), {
    status: "ignored",
    reason: "current"
  });
});

test("invalid change values are treated as external empty snapshots safely", async () => {
  const { sync } = createRecorder();
  await sync.set("theme", "dark");

  assert.deepEqual(sync.applyChange(null), { status: "applied", reason: "external" });
  assert.deepEqual(sync.getSnapshot(), {});
  assert.deepEqual(sync.applyChange([]), { status: "ignored", reason: "current" });
});

test("no secret values are printed while reconciling writes and echoes", async () => {
  const methods = ["log", "info", "warn", "error", "debug", "trace"];
  const originals = new Map();
  const printed = [];
  for (const method of methods) {
    originals.set(method, console[method]);
    console[method] = (...args) => {
      printed.push(args.map(String).join(" "));
    };
  }

  try {
    const { sync, writes } = createRecorder();
    await sync.set("webdavUsername", "tester");
    const staleEcho = structuredClone(writes.at(-1));
    await sync.set("webdavPassword", SECRET);
    sync.applyChange(staleEcho);
    sync.applyChange({
      webdavUsername: "tester",
      webdavPassword: SECRET,
      theme: "dark"
    });
    sync.applyChange(writes.at(-1));
  } finally {
    for (const method of methods) console[method] = originals.get(method);
  }

  assert.deepEqual(printed, []);
  for (const line of printed) {
    assert.equal(line.includes(SECRET), false);
  }
});

test("persist failures do not break later queued writes", async () => {
  let attempt = 0;
  const persisted = [];
  const sync = createSettingsSync({
    persist: async snapshot => {
      attempt += 1;
      if (attempt === 1) throw new Error("storage unavailable");
      persisted.push(structuredClone(snapshot));
    }
  });

  await assert.rejects(sync.set("a", 1), /storage unavailable/);
  await sync.set("b", 2);

  assert.deepEqual(sync.getSnapshot(), { a: 1, b: 2 });
  assert.deepEqual(persisted.at(-1), { a: 1, b: 2 });
});
