/**
 * Pure, injectable settings write/change coordinator.
 *
 * `browser.storage.local` delivers `onChanged` events asynchronously. A stale
 * echo of an earlier write can arrive after a newer write and, if trusted
 * blindly, would roll the in-memory snapshot back (for example dropping
 * `webdavPassword` while credentials are written one key at a time).
 *
 * This module serializes writes through one queue and stores a small internal
 * metadata object (`__settingsMeta: { writerId, seq }`) alongside the settings.
 * Each extension context has a random `writerId`; every write increments a
 * local, monotonic `seq`. A change event is ignored only when it was written by
 * this same context with a sequence at or below the last local sequence. Any
 * other event is adopted, even when its settings are byte-identical to an
 * earlier snapshot written by this context. This is what makes a genuine
 * cross-context revert (for example provider `webdav` -> `google_drive`) win
 * over stale in-memory state.
 *
 * The metadata never becomes part of the settings exposed through `get()` or
 * `getSnapshot()`, so it cannot reach exports. It is deliberately kept out of
 * logs as well.
 */

export const SETTINGS_META_KEY = "__settingsMeta";

const isPlainSettingsObject = settings =>
  settings !== null && typeof settings === "object" && !Array.isArray(settings);

const cloneValue = value => {
  if (value === undefined) return undefined;
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
};

const createWriterId = () => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `settings-writer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
};

const readMeta = value => {
  if (!isPlainSettingsObject(value)) return null;
  const meta = value[SETTINGS_META_KEY];
  if (
    isPlainSettingsObject(meta) &&
    typeof meta.writerId === "string" &&
    meta.writerId !== "" &&
    Number.isInteger(meta.seq) &&
    meta.seq >= 0
  ) {
    return meta;
  }
  return null;
};

const withoutMeta = value => {
  if (!isPlainSettingsObject(value)) return {};
  const { [SETTINGS_META_KEY]: ignoredMeta, ...settings } = value;
  return settings;
};

/**
 * @param {Object} options
 * @param {(snapshot: Object) => Promise<unknown>} options.persist persists a
 *   settings snapshot including metadata. Calls are strictly serialized.
 * @param {string} [options.writerId] stable id for this context. Injectable for
 *   tests; defaults to a random per-context id.
 */
export const createSettingsSync = ({ persist, writerId = createWriterId() } = {}) => {
  if (typeof persist !== "function") {
    throw new TypeError("createSettingsSync() requires a persist function");
  }
  if (typeof writerId !== "string" || writerId === "") {
    throw new TypeError("writerId must be a non-empty string");
  }

  let current = {};
  let localSeq = 0;
  let writeQueue = Promise.resolve();

  // Read the live snapshot at execution time so an atomic `update()` applied
  // earlier in the queue is never overwritten by a stale captured snapshot.
  const persistCurrent = () => {
    const seq = localSeq + 1;
    localSeq = seq;
    const payload = {
      ...cloneValue(current),
      [SETTINGS_META_KEY]: { writerId, seq }
    };
    return persist(cloneValue(payload));
  };

  const enqueueWrite = () => {
    const task = writeQueue.then(() => persistCurrent());
    // Keep the queue usable after a failed write; callers still see the error.
    writeQueue = task.catch(() => {});
    return task;
  };

  /**
   * Replace the in-memory snapshot without writing. Used by initialization.
   * When the persisted metadata belongs to this writer, continue its sequence.
   */
  const load = settings => {
    const meta = readMeta(settings);
    current = cloneValue(withoutMeta(settings));
    if (meta !== null && meta.writerId === writerId) {
      localSeq = Math.max(localSeq, meta.seq);
    }
  };

  const getSnapshot = () => cloneValue(current);

  const get = id => current[id];

  /**
   * Apply one setting locally and enqueue a serialized write. The snapshot is
   * captured after the mutation, so concurrent calls persist every key.
   */
  const set = (id, value) => {
    current = { ...current, [id]: cloneValue(value) };
    return enqueueWrite();
  };

  /**
   * Replace the whole snapshot and enqueue a serialized write.
   */
  const replace = settings => {
    current = cloneValue(withoutMeta(settings));
    return enqueueWrite();
  };

  /**
   * Drop one or more keys from the snapshot and enqueue a serialized write.
   * Used to retire legacy settings after they have been migrated.
   */
  const remove = ids => {
    const toRemove = Array.isArray(ids) ? ids : [ids];
    const next = { ...current };
    for (const id of toRemove) delete next[id];
    current = next;
    return enqueueWrite();
  };

  /**
   * Enqueue a write of the current snapshot without changing it.
   */
  const save = () => enqueueWrite();

  /**
   * Atomically read one value, transform it, and persist the result inside the
   * write queue. The updater observes the latest value at execution time, so a
   * read-modify-write can never race a concurrent write.
   */
  const update = (id, updater) => {
    const task = writeQueue.then(async () => {
      const nextValue = await updater(cloneValue(current[id]));
      current = { ...current, [id]: cloneValue(nextValue) };
      return persistCurrent();
    });
    writeQueue = task.catch(() => {});
    return task;
  };

  /**
   * Reconcile an external `storage.local.onChanged` snapshot.
   *
   * - same writerId with seq <= last local seq: stale self echo, ignored
   * - same writerId with a newer seq: adopted defensively, sequence advanced
   * - any other writerId (or missing/invalid metadata): adopted even when the
   *   settings match an earlier snapshot this context wrote
   *
   * @returns {{status: "ignored" | "applied", reason: "self-echo" | "newer-self" | "external"}}
   */
  const applyChange = newValue => {
    const meta = readMeta(newValue);
    const next = cloneValue(withoutMeta(newValue));

    if (meta !== null && meta.writerId === writerId) {
      if (meta.seq <= localSeq) return { status: "ignored", reason: "self-echo" };
      localSeq = meta.seq;
      current = next;
      return { status: "applied", reason: "newer-self" };
    }

    current = next;
    return { status: "applied", reason: "external" };
  };

  const getRevision = () => localSeq;

  return {
    load,
    getSnapshot,
    get,
    set,
    replace,
    remove,
    save,
    update,
    applyChange,
    getRevision
  };
};
