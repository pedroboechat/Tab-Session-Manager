import {
  PROVIDER_TYPES,
  createListFailure,
  isProviderType,
  normalizeListResult
} from "./providerMeta.js";

export class ProviderDispatchError extends Error {
  constructor(message, { provider, code }) {
    super(message);
    this.name = "ProviderDispatchError";
    this.provider = provider;
    this.code = code;
  }
}

const getUnavailableCode = provider =>
  provider === PROVIDER_TYPES.NONE ? "no_provider" : "unsupported_provider";

const isAuthReason = value => {
  const text = String(value || "").toLowerCase();
  return /auth|unauthor|signin|sign_in|401|403|token/.test(text);
};

const getListFailureReason = error => {
  const candidate =
    typeof error?.reason === "string"
      ? error.reason
      : typeof error?.code === "string"
        ? error.code
        : typeof error?.message === "string"
          ? error.message
          : "";
  return isAuthReason(candidate) ? candidate : "list_failed";
};

/**
 * Build explicit provider dispatch around a map of provider API modules.
 * Only the requested provider is ever touched; there is no fall-through.
 */
export const createProviderDispatch = (providerAPIs = {}) => {
  const getProviderAPI = provider =>
    isProviderType(provider) ? providerAPIs[provider] : undefined;

  const requireProviderAPI = provider => {
    const providerAPI = getProviderAPI(provider);
    if (providerAPI) return providerAPI;

    const code = getUnavailableCode(provider);
    throw new ProviderDispatchError(`Cloud provider "${provider}" is not available (${code})`, {
      provider,
      code
    });
  };

  const listFiles = async provider => {
    const providerAPI = getProviderAPI(provider);
    if (!providerAPI) return createListFailure(getUnavailableCode(provider));

    try {
      return normalizeListResult(provider, await providerAPI.listFiles());
    } catch (error) {
      return createListFailure(getListFailureReason(error));
    }
  };

  const callProvider = async (provider, method, args) =>
    requireProviderAPI(provider)[method](...args);

  return {
    listFiles,
    uploadSession: (provider, session, fileId = "") =>
      callProvider(provider, "uploadSession", [session, fileId]),
    downloadFile: (provider, fileId) => callProvider(provider, "downloadFile", [fileId]),
    deleteFile: (provider, fileId) => callProvider(provider, "deleteFile", [fileId])
  };
};
