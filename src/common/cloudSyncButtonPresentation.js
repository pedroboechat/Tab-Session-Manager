/**
 * Pure presentation selector for the popup cloud-sync button.
 *
 * The popup needs to explain *why* a sync failed or why a sync is pending in
 * the button tooltip and inline status. Keeping the precedence here (instead of
 * inline in the component) makes it unit-testable and keeps the localized
 * message lookup at the edge: this module returns i18n message keys, never
 * translated strings.
 *
 * Precedence: signInRequired > error > in-progress > needsSync > default.
 *
 * @typedef {Object} CloudSyncButtonPresentation
 * @property {string} titleKey       i18n key for the button title/aria-label
 * @property {boolean} showBadge     whether to render the `!` badge
 * @property {boolean} isError       whether the badge uses the error styling
 */

/**
 * @param {{status?: string, needsSync?: boolean}} [state]
 * @returns {CloudSyncButtonPresentation}
 */
export const getCloudSyncButtonPresentation = ({ status, needsSync } = {}) => {
  if (status === "signInRequired") {
    return { titleKey: "signInRequiredLabel", showBadge: true, isError: true };
  }
  if (status === "error") {
    return { titleKey: "cloudSyncErrorLabel", showBadge: true, isError: true };
  }
  if (status === "pending" || status === "download" || status === "upload" || status === "delete") {
    return { titleKey: "cloudSyncInProgressLabel", showBadge: true, isError: false };
  }
  if (needsSync === true) {
    return { titleKey: "cloudSyncNeedsSyncLabel", showBadge: true, isError: false };
  }
  return { titleKey: "cloudSyncLabel", showBadge: false, isError: false };
};
