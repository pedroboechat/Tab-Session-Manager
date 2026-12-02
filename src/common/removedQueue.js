/**
 * Serialized read-modify-write for a provider's `removedQueue`.
 *
 * Deletions can be triggered concurrently (bulk delete loops, fire-and-forget
 * callers). Each push must observe the queue written by the previous push, so
 * every call runs through one promise chain instead of reading a stale
 * snapshot. The helper is injectable so the ordering can be tested purely.
 */
import { getProviderState, withProviderState } from "./cloudSyncStateModel.js";

/**
 * @param {Object} deps
 * @param {() => Promise<Object>|Object} [deps.loadState]
 * @param {(state: Object) => Promise<void>|void} [deps.saveState]
 * @param {(updater: (state: Object) => Object) => Promise<Object>} [deps.updateState]
 *   atomic read-modify-write; preferred so a concurrent sync cannot clobber push
 * @param {() => string} deps.getProvider
 * @returns {{push: (id: string) => Promise<{pushed: boolean, reason: string, state: Object}>}}
 */
export const createSerializedRemovedQueue = ({
  loadState,
  saveState,
  updateState,
  getProvider
} = {}) => {
  const hasAtomicUpdate = typeof updateState === "function";
  if (!hasAtomicUpdate && typeof loadState !== "function") {
    throw new TypeError(
      "createSerializedRemovedQueue() requires an updateState or loadState function"
    );
  }
  if (!hasAtomicUpdate && typeof saveState !== "function") {
    throw new TypeError(
      "createSerializedRemovedQueue() requires an updateState or saveState function"
    );
  }
  if (typeof getProvider !== "function") {
    throw new TypeError("createSerializedRemovedQueue() requires a getProvider function");
  }

  let tail = Promise.resolve();

  const pushAtomically = async (provider, id) => {
    let pushed = false;
    const state = await updateState(latest => {
      const providerState = getProviderState(latest, provider);
      if (providerState.removedQueue.includes(id)) return latest;
      pushed = true;
      return withProviderState(latest, provider, {
        removedQueue: [...providerState.removedQueue, id]
      });
    });
    return { pushed, reason: pushed ? "added" : "duplicate", state };
  };

  const pushWithLoadSave = async (provider, id) => {
    const state = await loadState();
    const providerState = getProviderState(state, provider);

    if (providerState.removedQueue.includes(id)) {
      return { pushed: false, reason: "duplicate", state };
    }

    const nextState = withProviderState(state, provider, {
      removedQueue: [...providerState.removedQueue, id]
    });
    await saveState(nextState);
    return { pushed: true, reason: "added", state: nextState };
  };

  const push = id => {
    const provider = getProvider();
    const task = tail.then(() =>
      hasAtomicUpdate ? pushAtomically(provider, id) : pushWithLoadSave(provider, id)
    );

    tail = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  };

  return { push };
};
