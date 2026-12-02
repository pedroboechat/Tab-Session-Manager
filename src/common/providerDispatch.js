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
    throw new ProviderDispatchError(
      `Cloud provider "${provider}" is not available (${code})`,
      { provider, code }
    );
  };

  const listFiles = async provider => {
    const providerAPI = getProviderAPI(provider);
    if (!providerAPI) return createListFailure(getUnavailableCode(provider));

    try {
      return normalizeListResult(provider, await providerAPI.listFiles());
    } catch {
      return createListFailure("list_failed");
    }
  };

  const callProvider = async (provider, method, args) =>
    requireProviderAPI(provider)[method](...args);

  return {
    listFiles,
    uploadSession: (provider, session, fileId = "") =>
      callProvider(provider, "uploadSession", [session, fileId]),
    downloadFile: (provider, fileId) =>
      callProvider(provider, "downloadFile", [fileId]),
    deleteFile: (provider, fileId) =>
      callProvider(provider, "deleteFile", [fileId])
  };
};
