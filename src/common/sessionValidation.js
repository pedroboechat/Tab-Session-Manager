/**
 * Validation for a single Tab Session Manager session payload.
 *
 * Cloud providers must call this before importing a downloaded session. It
 * rejects unrelated JSON (arrays, primitives, provider metadata) and malformed
 * session objects so a bad remote payload can never overwrite local data.
 */

const isPlainObject = value => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const isFiniteNumber = value => typeof value === "number" && Number.isFinite(value);

const isNonEmptyString = value => typeof value === "string" && value.trim() !== "";

/**
 * @param {unknown} value
 * @returns {boolean} true when `value` is a well-formed TSM session
 */
export const isValidTSMSession = value => {
  if (!isPlainObject(value)) return false;
  if (!isNonEmptyString(value.id)) return false;
  if (typeof value.name !== "string") return false;
  if (!isFiniteNumber(value.date)) return false;
  if (!isFiniteNumber(value.lastEditedTime)) return false;
  if (!isPlainObject(value.windows)) return false;
  if (!isFiniteNumber(value.tabsNumber)) return false;
  if (!Array.isArray(value.tag)) return false;
  if (!value.tag.every(tag => typeof tag === "string")) return false;
  return true;
};
