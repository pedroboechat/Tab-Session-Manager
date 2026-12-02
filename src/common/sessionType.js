/**
 * Session-type classification and sync inclusion helpers.
 *
 * These functions are browser-free and operate on plain objects so they can be
 * shared by the background sync engine and exercised directly by Node tests.
 *
 * A session stores its type in `session.tag`:
 * - `regular`     auto-saved regular session
 * - `winClose`    saved when a window is closed
 * - `browserExit` saved when the browser exits
 * - `temp`        transient auto-save (never synced)
 * - anything else user-saved session
 */

export const SESSION_TYPES = Object.freeze({
  USER_SAVED: "userSaved",
  REGULAR: "regular",
  WIN_CLOSE: "winClose",
  BROWSER_EXIT: "browserExit",
  TEMP: "temp"
});

const getTags = session => {
  if (!session || !Array.isArray(session.tag)) return [];
  return session.tag;
};

/**
 * Classify a session by its tags.
 * @param {Object} session
 * @returns {"userSaved"|"regular"|"winClose"|"browserExit"|"temp"}
 */
export const getSessionType = session => {
  const tags = getTags(session);
  if (tags.includes(SESSION_TYPES.TEMP)) return SESSION_TYPES.TEMP;
  if (tags.includes(SESSION_TYPES.REGULAR)) return SESSION_TYPES.REGULAR;
  if (tags.includes(SESSION_TYPES.WIN_CLOSE)) return SESSION_TYPES.WIN_CLOSE;
  if (tags.includes(SESSION_TYPES.BROWSER_EXIT)) return SESSION_TYPES.BROWSER_EXIT;
  return SESSION_TYPES.USER_SAVED;
};

/**
 * Check whether a session type is enabled in the settings snapshot.
 * Settings default to enabled (`true`) when absent, except for `temp`.
 * @param {string} type
 * @param {Object} settings
 * @returns {boolean}
 */
export const isSessionTypeEnabled = (type, settings = {}) => {
  switch (type) {
    case SESSION_TYPES.REGULAR:
      return settings.syncRegularSessions !== false;
    case SESSION_TYPES.WIN_CLOSE:
      return settings.syncWinCloseSessions !== false;
    case SESSION_TYPES.BROWSER_EXIT:
      return settings.syncBrowserExitSessions !== false;
    case SESSION_TYPES.USER_SAVED:
      return settings.syncUserSavedSessions !== false;
    case SESSION_TYPES.TEMP:
      return false;
    default:
      return true;
  }
};

/**
 * Check whether a session should participate in sync at all.
 * @param {Object} session
 * @param {Object} settings
 * @returns {boolean}
 */
export const isSessionIncludedInSync = (session, settings = {}) => {
  return isSessionTypeEnabled(getSessionType(session), settings);
};
