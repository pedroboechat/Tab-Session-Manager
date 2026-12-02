import browser from "webextension-polyfill";
import log from "loglevel";
import { clientId, clientSecret } from "../credentials";
import { getSettings, setSettings } from "../settings/settings";
import { ensureCloudSyncState, saveCloudSyncState } from "./cloudSyncState";
import { createGoogleAuth } from "../common/googleAuth.js";

const logDir = "background/cloudAuth";

const getAuthCode = async (email = "", shouldShowLogin = true) => {
  log.log(logDir, "getAuthCode()");
  const scopes = [
    "https://www.googleapis.com/auth/drive.appfolder",
    "https://www.googleapis.com/auth/userinfo.email"
  ];
  const redirectUri = browser.identity.getRedirectURL();
  const authURL =
    "https://accounts.google.com/o/oauth2/v2/auth" +
    `?client_id=${clientId}` +
    `&response_type=code` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&scope=${encodeURIComponent(scopes.join(" "))}` +
    `&access_type=offline` +
    `&prompt=consent` +
    (email && `&login_hint=${email}`);

  const redirectedURL = await browser.identity
    .launchWebAuthFlow({
      url: authURL,
      interactive: shouldShowLogin
      // interactiveについて
      // ユーザが手動操作したとき: true 必要に応じてログインプロンプトが表示される
      // 自動同期時: false 手動ログインが必要な場合はサイレントに終了しエラーを返す
    })
    .catch(async e => {
      log.error(logDir, "getAuthCode()", e);
      throw new Error();
    });

  const params = new URL(redirectedURL.replace("#", "?")).searchParams;
  if (params.has("error")) {
    log.error(logDir, "getAuthCode()", params.get("error"));
    throw new Error();
  }

  return params.get("code");
};

const googleAuth = createGoogleAuth({
  fetchImpl: (...args) => fetch(...args),
  getAuthCode,
  getSettings,
  setSettings,
  loadState: ensureCloudSyncState,
  saveState: saveCloudSyncState,
  getRedirectURL: () => browser.identity.getRedirectURL(),
  clientId,
  clientSecret,
  now: () => Date.now()
});

export const signInGoogle = () => googleAuth.signIn();
export const signOutGoogle = () => googleAuth.signOut();
export const refreshAccessToken = shouldShowLogin => googleAuth.refreshAccessToken(shouldShowLogin);
export const getEmail = accessToken => googleAuth.getEmail(accessToken);
