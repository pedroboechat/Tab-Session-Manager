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
 * @param {() => Promise<Object>|Object} deps.loadState
 * @param {(state: Object) => Promise<void>|void} deps.saveState
 * @param {() => string} deps.getProvider
 * @returns {{push: (id: string) => Promise<{pushed: boolean, reason: string, state: Object}>}}
 */
export const createSerializedRemovedQueue = ({ loadState, saveState, getProvider } = {}) => {
  if (typeof loadState !== "function") {
    throw new TypeError("createSerializedRemovedQueue() requires a loadState function");
  }
  if (typeof saveState !== "function") {
    throw new TypeError("createSerializedRemovedQueue() requires a saveState function");
  }
  if (typeof getProvider !== "function") {
    throw new TypeError("createSerializedRemovedQueue() requires a getProvider function");
  }

  let tail = Promise.resolve();

  const push = id => {
    const provider = getProvider();
    const task = tail.then(async () => {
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
    });

    tail = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  };

  return { push };
};
