/**
 * Pure Google OAuth and identity logic.
 *
 * The browser adapter in `src/background/cloudAuth.js` injects the WebExtension
 * auth flow, settings storage, and cloud-sync state persistence. Keeping this
 * module free of browser imports lets sign-in, sign-out, silent refresh, and
 * identity reconciliation be unit-tested directly.
 */
import { ensureProviderIdentity } from "./cloudSyncStateModel.js";

const GOOGLE_PROVIDER = "google_drive";
const TOKEN_URL = "https://www.googleapis.com/oauth2/v4/token";
const USERINFO_URL = "https://www.googleapis.com/oauth2/v1/userinfo";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";

const isNonEmptyString = value => typeof value === "string" && value.trim() !== "";
const isAuthStatus = status => status === 401 || status === 403;
const isServerStatus = status => typeof status === "number" && status >= 500;

const isAuthReason = value => {
  const text = String(value || "").toLowerCase();
  return /auth|unauthor|signin|sign_in|401|403|token/.test(text);
};

const getBodyErrorCode = body => {
  if (!body || typeof body !== "object" || !body.error) return null;
  const error = body.error;
  if (typeof error === "string") return error;
  if (typeof error === "number") return error;
  return error.code ?? error.status ?? null;
};

export const getAuthFailureReason = (status, body) => {
  if (isAuthStatus(status)) return "unauthorized";
  if (isServerStatus(status)) return "server_error";

  const bodyCode = getBodyErrorCode(body);
  if (isAuthStatus(Number(bodyCode))) return "unauthorized";
  if (isServerStatus(Number(bodyCode))) return "server_error";
  if (bodyCode !== null) return "api_error";
  if (body && typeof body === "object" && body.error) return "api_error";

  return "request_failed";
};

export class GoogleAuthError extends Error {
  constructor(reason, { status = null } = {}) {
    super(reason);
    this.name = "GoogleAuthError";
    this.reason = reason;
    this.code = reason;
    this.status = status;
  }
}

const readJson = async response => {
  try {
    return await response.json();
  } catch {
    return null;
  }
};

/**
 * Create the Google auth operations against injected dependencies.
 *
 * @param {Object} deps
 * @param {Function} deps.fetchImpl
 * @param {(email: string, shouldShowLogin: boolean) => Promise<string>} deps.getAuthCode
 * @param {(key: string) => any} deps.getSettings
 * @param {(key: string, value: any) => Promise<void>} deps.setSettings
 * @param {() => Promise<Object>|Object} deps.loadState
 * @param {(state: Object) => Promise<void>|void} deps.saveState
 * @param {() => string} deps.getRedirectURL
 * @param {string} deps.clientId
 * @param {string} deps.clientSecret
 * @param {() => number} [deps.now]
 */
export const createGoogleAuth = ({
  fetchImpl,
  getAuthCode,
  getSettings,
  setSettings,
  loadState,
  saveState,
  getRedirectURL,
  clientId,
  clientSecret,
  now = () => Date.now()
} = {}) => {
  const doFetch = (...args) => fetchImpl(...args);

  const setTokenExpiration = expirationSec => {
    const seconds =
      typeof expirationSec === "number" && Number.isFinite(expirationSec) ? expirationSec : 0;
    return setSettings("tokenExpiration", now() + seconds * 1000);
  };

  /**
   * Write through the per-provider state model so a changed Google account
   * resets only the Google ledger/queue, while the same account is retained.
   * Invalid emails never touch state.
   */
  const applyGoogleIdentity = async email => {
    if (!isNonEmptyString(email)) return;
    const currentState = (await loadState()) || {};
    const nextState = ensureProviderIdentity(currentState, GOOGLE_PROVIDER, email);
    await saveState(nextState);
  };

  const getEmail = async accessToken => {
    const url = `${USERINFO_URL}?access_token=${encodeURIComponent(accessToken || "")}`;
    let response;
    try {
      response = await doFetch(url);
    } catch {
      throw new GoogleAuthError("request_failed");
    }

    const result = await readJson(response);
    if (!response || response.ok !== true) {
      throw new GoogleAuthError(getAuthFailureReason(response?.status, result), {
        status: response?.status ?? null
      });
    }
    if (result && result.error) {
      throw new GoogleAuthError(getAuthFailureReason(response.status, result), {
        status: response.status
      });
    }

    const email = result?.email;
    if (!isNonEmptyString(email)) throw new GoogleAuthError("invalid_email");
    return email;
  };

  const requestTokens = async params => {
    let response;
    try {
      response = await doFetch(TOKEN_URL, {
        method: "POST",
        body: JSON.stringify(params)
      });
    } catch {
      throw new GoogleAuthError("request_failed");
    }

    const result = await readJson(response);
    if (!response || response.ok !== true) {
      throw new GoogleAuthError(getAuthFailureReason(response?.status, result), {
        status: response?.status ?? null
      });
    }
    if (!result || result.error) {
      throw new GoogleAuthError(getAuthFailureReason(response?.status ?? 200, result), {
        status: response?.status ?? null
      });
    }
    if (!isNonEmptyString(result.access_token)) {
      throw new GoogleAuthError("invalid_token", { status: response?.status ?? null });
    }
    return result;
  };

  const getRefreshTokens = authCode =>
    requestTokens({
      client_id: clientId,
      client_secret: clientSecret,
      code: authCode,
      grant_type: "authorization_code",
      redirect_uri: getRedirectURL()
    });

  const getAccessToken = refreshToken =>
    requestTokens({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken
    });

  const revokeToken = async token => {
    if (!token) return;
    try {
      await doFetch(REVOKE_URL, {
        method: "POST",
        body: JSON.stringify({ token })
      });
    } catch {
      // Revocation is best-effort; local sign-out must still complete.
    }
  };

  const signIn = async () => {
    try {
      const authCode = await getAuthCode("", true);
      const tokens = await getRefreshTokens(authCode);
      const email = await getEmail(tokens.access_token);
      await applyGoogleIdentity(email);
      await setSettings("signedInEmail", email);
      await setSettings("accessToken", tokens.access_token);
      await setSettings("refreshToken", tokens.refresh_token);
      await setTokenExpiration(tokens.expires_in);
      return true;
    } catch {
      return false;
    }
  };

  const signOut = async () => {
    try {
      const currentEmail = getSettings("signedInEmail");
      const accessToken = getSettings("accessToken");
      const refreshToken = getSettings("refreshToken");
      await applyGoogleIdentity(currentEmail);
      await revokeToken(accessToken);
      await revokeToken(refreshToken);
      await setSettings("signedInEmail", "");
      await setSettings("accessToken", "");
      await setSettings("refreshToken", "");
      return true;
    } catch {
      return false;
    }
  };

  const refreshAccessToken = async (shouldShowLogin = true) => {
    const currentAccessToken = getSettings("accessToken");
    const tokenExpiration = getSettings("tokenExpiration");
    if (now() < tokenExpiration) return currentAccessToken;

    const refreshToken = getSettings("refreshToken");

    let refreshError = null;
    try {
      const result = await getAccessToken(refreshToken);
      await setSettings("accessToken", result.access_token);
      await setTokenExpiration(result.expires_in);
      return result.access_token;
    } catch (error) {
      refreshError = error;
      try {
        const currentEmail = getSettings("signedInEmail");
        const authCode = await getAuthCode(currentEmail || "", shouldShowLogin);
        const tokens = await getRefreshTokens(authCode);
        const email = await getEmail(tokens.access_token);
        await applyGoogleIdentity(email);
        await setSettings("signedInEmail", email);
        await setSettings("accessToken", tokens.access_token);
        await setSettings("refreshToken", tokens.refresh_token);
        await setTokenExpiration(tokens.expires_in);
        return tokens.access_token;
      } catch (interactiveError) {
        if (isAuthReason(refreshError?.reason)) throw refreshError;
        throw interactiveError;
      }
    }
  };

  return {
    signIn,
    signOut,
    refreshAccessToken,
    getEmail,
    getRefreshTokens,
    getAccessToken,
    applyGoogleIdentity
  };
};
