/**
 * Pure classifier for errors thrown by provider operations during a sync.
 *
 * List failures already arrive as a typed `reason`, but upload/download/delete
 * operations throw. Those errors must be partitioned the same way so an auth
 * failure surfaces `signInRequired` while any other failure shows the generic
 * sync error badge. Kept pure so the mapping is unit-testable.
 */

const AUTH_PATTERN = /auth|unauthor|signin|sign_in|401|403|token/;

const collectText = error => {
  if (error === null || error === undefined) return "";
  if (typeof error === "string") return error;
  if (typeof error !== "object") return String(error);
  return [error.code, error.reason, error.status, error.message]
    .filter(value => value !== null && value !== undefined && value !== "")
    .map(String)
    .join(" ");
};

/**
 * @param {unknown} error
 * @returns {boolean} true when the error indicates a sign-in/authorization issue
 */
export const isSyncAuthError = error => AUTH_PATTERN.test(collectText(error).toLowerCase());

/**
 * @param {unknown} error
 * @returns {{status: "signInRequired"|"error", requiresSignIn: boolean, showBadge: boolean}}
 */
export const classifySyncError = error =>
  isSyncAuthError(error)
    ? { status: "signInRequired", requiresSignIn: true, showBadge: true }
    : { status: "error", requiresSignIn: false, showBadge: true };
