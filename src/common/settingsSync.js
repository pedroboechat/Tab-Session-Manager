/**
 * Pure, injectable settings write/change coordinator.
 *
 * `browser.storage.local` delivers `onChanged` events asynchronously. A stale
 * echo of an earlier write can arrive after a newer write and, if trusted
 * blindly, would roll the in-memory snapshot back (for example dropping
 * `webdavPassword` while credentials are written one key at a time).
 *
 * This module serializes writes through one queue and records a revision plus
 * canonical snapshot for every write performed by this context. Change events
 * that match an older self-originated snapshot are ignored, while genuine
 * external changes (a snapshot this context never wrote) are adopted.
 *
 * It deliberately has no browser or logging dependency so it can be unit
 * tested directly with an injected `persist` function.
 */

const isPlainSettingsObject = settings =>
  settings !== null && typeof settings === "object" && !Array.isArray(settings);

const cloneValue = value => {
  if (value === undefined) return undefined;
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
};

const canonicalize = value => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isPlainSettingsObject(value)) {
    const canonical = {};
    for (const key of Object.keys(value).sort()) canonical[key] = canonicalize(value[key]);
    return canonical;
  }
  return value;
};

// Key order must not affect identity: a self echo can come back with the same
// entries ordered differently after a storage round trip.
const snapshotKey = value => JSON.stringify(canonicalize(value));

const DEFAULT_MAX_TRACKED_WRITES = 50;

/**
 * @param {Object} options
 * @param {(snapshot: Object) => Promise<unknown>} options.persist persists a
 *   settings snapshot. Calls are strictly serialized.
 * @param {number} [options.maxTrackedWrites] how many self-originated snapshots
 *   to remember for stale-echo detection.
 */
export const createSettingsSync = ({
  persist,
  maxTrackedWrites = DEFAULT_MAX_TRACKED_WRITES
} = {}) => {
  if (typeof persist !== "function") {
    throw new TypeError("createSettingsSync() requires a persist function");
  }
  if (!Number.isInteger(maxTrackedWrites) || maxTrackedWrites < 1) {
    throw new TypeError("maxTrackedWrites must be a positive integer");
  }

  let current = {};
  let revision = 0;
  let writeQueue = Promise.resolve();
  const selfSnapshots = new Map();

  const trackWrite = snapshot => {
    revision += 1;
    const key = snapshotKey(snapshot);
    // Refresh insertion order so eviction drops the genuinely oldest snapshot.
    selfSnapshots.delete(key);
    selfSnapshots.set(key, revision);
    while (selfSnapshots.size > maxTrackedWrites) {
      selfSnapshots.delete(selfSnapshots.keys().next().value);
    }
  };

  const enqueueWrite = snapshot => {
    const copy = cloneValue(snapshot);
    trackWrite(copy);
    const task = writeQueue.then(() => persist(cloneValue(copy)));
    // Keep the queue usable after a failed write; callers still see the error.
    writeQueue = task.catch(() => {});
    return task;
  };

  /**
   * Replace the in-memory snapshot without writing. Used by initialization.
   */
  const load = settings => {
    current = isPlainSettingsObject(settings) ? cloneValue(settings) : {};
  };

  const getSnapshot = () => cloneValue(current);

  const get = id => current[id];

  /**
   * Apply one setting locally and enqueue a serialized write. The snapshot is
   * captured after the mutation, so concurrent calls persist every key.
   */
  const set = (id, value) => {
    current = { ...current, [id]: cloneValue(value) };
    return enqueueWrite(current);
  };

  /**
   * Replace the whole snapshot and enqueue a serialized write.
   */
  const replace = settings => {
    current = isPlainSettingsObject(settings) ? cloneValue(settings) : {};
    return enqueueWrite(current);
  };

  /**
   * Enqueue a write of the current snapshot without changing it.
   */
  const save = () => enqueueWrite(current);

  /**
   * Reconcile an external `storage.local.onChanged` snapshot.
   *
   * - identical to the current snapshot: ignored (latest self echo or no-op)
   * - matches an older snapshot this context wrote: ignored (stale self echo)
   * - anything else: adopted as a genuine external update
   *
   * @returns {{status: "ignored" | "applied", reason: "current" | "stale-self" | "external"}}
   */
  const applyChange = newValue => {
    const next = isPlainSettingsObject(newValue) ? newValue : {};
    const key = snapshotKey(next);
    if (key === snapshotKey(current)) {
      return { status: "ignored", reason: "current" };
    }
    if (selfSnapshots.has(key)) {
      return { status: "ignored", reason: "stale-self" };
    }
    current = cloneValue(next);
    return { status: "applied", reason: "external" };
  };

  const getRevision = () => revision;

  return {
    load,
    getSnapshot,
    get,
    set,
    replace,
    save,
    applyChange,
    getRevision
  };
};
