import { test } from "node:test";
import assert from "node:assert/strict";

import { createSerializedRemovedQueue } from "../../src/common/removedQueue.js";

const PROVIDER = "google_drive";

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const createHarness = (removedQueue = []) => {
  let current = {
    [PROVIDER]: {
      identity: "user@example.com",
      lastSuccessfulListAt: 1,
      syncedFiles: {},
      removedQueue: [...removedQueue],
      hasCompletedInitialSync: true
    }
  };
  const saves = [];

  const pusher = createSerializedRemovedQueue({
    loadState: async () => {
      await delay(5);
      return structuredClone(current);
    },
    saveState: async state => {
      await delay(5);
      current = structuredClone(state);
      saves.push(current[PROVIDER].removedQueue.slice());
    },
    getProvider: () => PROVIDER
  });

  return {
    pusher,
    getQueue: () => current[PROVIDER].removedQueue.slice(),
    saves
  };
};

test("three concurrent pushes all survive in enqueue order", async () => {
  const harness = createHarness(["existing"]);

  const results = await Promise.all([
    harness.pusher.push("a"),
    harness.pusher.push("b"),
    harness.pusher.push("c")
  ]);

  assert.deepEqual(harness.getQueue(), ["existing", "a", "b", "c"]);
  assert.deepEqual(
    results.map(result => result.pushed),
    [true, true, true]
  );
  assert.deepEqual(harness.saves, [
    ["existing", "a"],
    ["existing", "a", "b"],
    ["existing", "a", "b", "c"]
  ]);
});

test("concurrent duplicate ids are only queued once", async () => {
  const harness = createHarness(["existing"]);

  const results = await Promise.all([
    harness.pusher.push("a"),
    harness.pusher.push("a"),
    harness.pusher.push("b")
  ]);

  assert.deepEqual(harness.getQueue(), ["existing", "a", "b"]);
  assert.deepEqual(
    results.map(result => result.pushed),
    [true, false, true]
  );
  assert.equal(results[1].reason, "duplicate");
});

test("a pre-existing queue is preserved in order", async () => {
  const harness = createHarness(["keep-1", "keep-2"]);

  await harness.pusher.push("new-id");

  assert.deepEqual(harness.getQueue(), ["keep-1", "keep-2", "new-id"]);
});
