/**
 * Pure helpers for the provider-aware cloud sync settings UI.
 *
 * The settings UI keeps a sign-in status for *every* provider at once so that
 * switching the active provider never discards the other provider's state.
 * Nothing here touches extension storage or the DOM, so the reducers can be
 * exercised directly from Node tests.
 *
 * @typedef {Object} ProviderStatus
 * @property {string} activeProvider
 * @property {{google_drive: Object, webdav: Object}} providers
 */

import {
  PROVIDER_TYPES,
  isProviderType,
  resolveActiveProvider,
  resolveProviderSignIn
} from "./providerMeta.js";

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

const toNullableString = value => (typeof value === "string" && value !== "" ? value : null);

const emptyProviderStatus = provider => {
  switch (provider) {
    case PROVIDER_TYPES.GOOGLE_DRIVE:
      return { signedIn: false, email: null };
    case PROVIDER_TYPES.WEBDAV:
      return { signedIn: false, serverUrl: null, username: null };
    default:
      return { signedIn: false };
  }
};

const normalizeProviderStatus = (provider, status) => {
  if (!isObject(status)) return emptyProviderStatus(provider);

  switch (provider) {
    case PROVIDER_TYPES.GOOGLE_DRIVE:
      return {
        signedIn: status.signedIn === true,
        email: toNullableString(status.email)
      };
    case PROVIDER_TYPES.WEBDAV:
      return {
        signedIn: status.signedIn === true,
        serverUrl: toNullableString(status.serverUrl),
        username: toNullableString(status.username)
      };
    default:
      return { signedIn: status.signedIn === true };
  }
};

const cloneProviders = providers => {
  const source = isObject(providers) ? providers : {};
  return {
    [PROVIDER_TYPES.GOOGLE_DRIVE]: normalizeProviderStatus(
      PROVIDER_TYPES.GOOGLE_DRIVE,
      source[PROVIDER_TYPES.GOOGLE_DRIVE]
    ),
    [PROVIDER_TYPES.WEBDAV]: normalizeProviderStatus(
      PROVIDER_TYPES.WEBDAV,
      source[PROVIDER_TYPES.WEBDAV]
    )
  };
};

const normalizeStatus = current => {
  const source = isObject(current) ? current : {};
  const activeProvider = isProviderType(source.activeProvider)
    ? source.activeProvider
    : resolveActiveProvider(undefined);
  return { activeProvider, providers: cloneProviders(source.providers) };
};

/**
 * Build a status snapshot from a plain settings object.
 *
 * @param {Object} [settings]
 * @returns {ProviderStatus}
 */
export const getProviderStatus = (settings = {}) => {
  const source = isObject(settings) ? settings : {};
  return {
    activeProvider: resolveActiveProvider(source.cloudProvider),
    providers: {
      [PROVIDER_TYPES.GOOGLE_DRIVE]: {
        signedIn: resolveProviderSignIn(PROVIDER_TYPES.GOOGLE_DRIVE, source),
        email: toNullableString(source.signedInEmail)
      },
      [PROVIDER_TYPES.WEBDAV]: {
        signedIn: resolveProviderSignIn(PROVIDER_TYPES.WEBDAV, source),
        serverUrl: toNullableString(source.webdavServerUrl),
        username: toNullableString(source.webdavUsername)
      }
    }
  };
};

/**
 * Switch the active provider while retaining every provider's status.
 *
 * @param {ProviderStatus} current
 * @param {string|{provider: string}} next
 * @returns {ProviderStatus}
 */
export const nextProviderStatus = (current, next) => {
  const status = normalizeStatus(current);
  const candidate = typeof next === "string" ? next : isObject(next) ? next.provider : undefined;
  return {
    activeProvider: isProviderType(candidate) ? candidate : status.activeProvider,
    providers: cloneProviders(status.providers)
  };
};

/**
 * Merge a partial status into one provider, leaving the other provider alone.
 *
 * @param {ProviderStatus} current
 * @param {string} provider
 * @param {Object} patch
 * @returns {ProviderStatus}
 */
export const updateProviderStatus = (current, provider, patch) => {
  const status = normalizeStatus(current);
  if (!isProviderType(provider)) return status;

  const merged = {
    ...status.providers[provider],
    ...(isObject(patch) ? patch : {})
  };
  const providers = cloneProviders(status.providers);
  providers[provider] = normalizeProviderStatus(provider, merged);

  return { activeProvider: status.activeProvider, providers };
};

/**
 * Read the active provider's status without mutating the snapshot.
 *
 * @param {ProviderStatus} current
 * @returns {Object|null}
 */
export const getActiveProviderStatus = current => {
  const status = normalizeStatus(current);
  return status.providers[status.activeProvider] || null;
};
