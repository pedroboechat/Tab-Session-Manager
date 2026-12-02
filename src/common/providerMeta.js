/**
 * Provider metadata shared by the popup and the background dispatch layer.
 * Both providers are always described here so callers never have to branch on
 * the currently selected provider to know which providers exist.
 */
export const PROVIDER_TYPES = Object.freeze({
  GOOGLE_DRIVE: "google_drive",
  WEBDAV: "webdav",
  NONE: "none"
});

export const PROVIDER_META = Object.freeze({
  [PROVIDER_TYPES.GOOGLE_DRIVE]: Object.freeze({
    type: PROVIDER_TYPES.GOOGLE_DRIVE,
    label: "Google Drive",
    icon: "/icons/google_signin.png",
    authType: "oauth"
  }),
  [PROVIDER_TYPES.WEBDAV]: Object.freeze({
    type: PROVIDER_TYPES.WEBDAV,
    label: "WebDAV",
    icon: "/icons/icon.png",
    authType: "credentials"
  })
});

export const PROVIDER_LIST = Object.freeze([
  PROVIDER_META[PROVIDER_TYPES.GOOGLE_DRIVE],
  PROVIDER_META[PROVIDER_TYPES.WEBDAV]
]);

export const isProviderType = provider =>
  Object.prototype.hasOwnProperty.call(PROVIDER_META, provider);

export const getProviderMeta = provider => PROVIDER_META[provider] || null;

export const getProviderLabel = provider => {
  const meta = getProviderMeta(provider);
  return meta ? meta.label : "None";
};

/**
 * Resolve the provider selected in settings. Older installs have no
 * `cloudProvider` value, so Google Drive stays the default.
 */
export const resolveActiveProvider = configuredProvider => {
  if (
    configuredProvider === undefined ||
    configuredProvider === null ||
    configuredProvider === ""
  ) {
    return PROVIDER_TYPES.GOOGLE_DRIVE;
  }
  return isProviderType(configuredProvider) ? configuredProvider : PROVIDER_TYPES.NONE;
};

/**
 * Check sign-in state from a plain settings snapshot instead of reading
 * extension storage directly, which keeps the decision testable.
 */
export const resolveProviderSignIn = (provider, settings = {}) => {
  switch (provider) {
    case PROVIDER_TYPES.GOOGLE_DRIVE:
      return Boolean(settings.signedInEmail);
    case PROVIDER_TYPES.WEBDAV:
      return Boolean(settings.webdavSignedIn && settings.webdavServerUrl);
    default:
      return false;
  }
};

export const createListFailure = reason => ({
  ok: false,
  complete: false,
  files: [],
  reason
});

/**
 * Coerce a provider list response into the typed list result used by sync.
 * The legacy provider modules returned a bare array; treat that as a complete
 * list until the hardened clients return their own typed result.
 */
export const normalizeListResult = (provider, result) => {
  if (!isProviderType(provider)) return createListFailure("unsupported_provider");
  if (Array.isArray(result)) {
    return { ok: true, complete: true, files: result, reason: null };
  }
  if (!result || typeof result !== "object" || typeof result.ok !== "boolean") {
    return createListFailure("invalid_list_result");
  }

  const files = Array.isArray(result.files) ? result.files : [];
  if (!result.ok) {
    return {
      ok: false,
      complete: false,
      files,
      reason: result.reason || "list_failed"
    };
  }
  if (!Array.isArray(result.files)) {
    return createListFailure("invalid_list_result");
  }

  return {
    ok: true,
    complete: result.complete === true,
    files,
    reason: null
  };
};
