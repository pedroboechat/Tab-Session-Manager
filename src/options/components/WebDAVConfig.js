import React, { Component } from "react";
import browser from "webextension-polyfill";
import { normalizeWebDAVUrl, isHttp, getPermissionOrigin } from "src/common/webdavUrl.js";

const t = (key, replacements) => browser.i18n.getMessage(key, replacements);

export default class WebDAVConfig extends Component {
  constructor(props) {
    super(props);
    this.state = {
      serverUrl: "",
      username: "",
      password: "",
      isConnecting: false,
      connectionStatus: null,
      connectionMessage: "",
      isSignedIn: false,
      signedInServerUrl: "",
      signedInUsername: ""
    };
    this.isMounted = false;
  }

  componentDidMount() {
    this.isMounted = true;
    this.loadStatus();
  }

  componentWillUnmount() {
    this.isMounted = false;
  }

  setStateIfMounted = updater => {
    if (this.isMounted) this.setState(updater);
  };

  notifyStatus(signedIn, serverUrl, username) {
    if (typeof this.props.onStatusChange !== "function") return;
    this.props.onStatusChange({
      signedIn: Boolean(signedIn),
      serverUrl: serverUrl || null,
      username: username || null
    });
  }

  async loadStatus() {
    const initial = this.props.status;
    if (initial) {
      this.setStateIfMounted({
        isSignedIn: Boolean(initial.signedIn),
        signedInServerUrl: initial.serverUrl || "",
        signedInUsername: initial.username || ""
      });
    }

    try {
      const response = await browser.runtime.sendMessage({ message: "getWebDAVStatus" });
      if (!response) return;

      const signedIn = Boolean(response.isSignedIn);
      const serverUrl = response.serverUrl || "";
      const username = response.username || "";

      this.setStateIfMounted({
        isSignedIn: signedIn,
        signedInServerUrl: serverUrl,
        signedInUsername: username
      });
      this.notifyStatus(signedIn, serverUrl, username);
    } catch (error) {
      console.error(error);
    }
  }

  handleInputChange = event => {
    const { name, value } = event.target;
    this.setStateIfMounted({ [name]: value, connectionStatus: null, connectionMessage: "" });
  };

  handleSignIn = async () => {
    const { serverUrl, username, password } = this.state;

    if (!serverUrl || !username || !password) {
      this.setStateIfMounted({
        connectionStatus: "error",
        connectionMessage: t("webdavFillAllFieldsLabel")
      });
      return;
    }

    const normalizedUrl = normalizeWebDAVUrl(serverUrl);
    const permissionOrigin = getPermissionOrigin(normalizedUrl);
    if (normalizedUrl === "" || permissionOrigin === "") {
      this.setStateIfMounted({
        connectionStatus: "error",
        connectionMessage: t("webdavInvalidUrlLabel")
      });
      return;
    }

    this.setStateIfMounted({ isConnecting: true, connectionStatus: null, connectionMessage: "" });

    try {
      // Must be the first await in the click handler so the browser keeps the
      // user gesture required by `permissions.request`.
      const isGranted = await browser.permissions.request({
        origins: [`${permissionOrigin}/*`]
      });
      if (!isGranted) {
        this.setStateIfMounted({
          isConnecting: false,
          connectionStatus: "error",
          connectionMessage: t("webdavPermissionDeniedLabel")
        });
        return;
      }

      const response = await browser.runtime.sendMessage({
        message: "signInWebDAV",
        serverUrl: normalizedUrl,
        username,
        password
      });

      if (!response) {
        this.setStateIfMounted({
          isConnecting: false,
          connectionStatus: "error",
          connectionMessage: t("webdavConnectionFailedLabel")
        });
        return;
      }

      this.setStateIfMounted({
        isConnecting: false,
        isSignedIn: true,
        signedInServerUrl: normalizedUrl,
        signedInUsername: username,
        serverUrl: normalizedUrl,
        password: "",
        connectionStatus: "success",
        connectionMessage: t("webdavSignInSuccessLabel")
      });
      this.notifyStatus(true, normalizedUrl, username);
    } catch (error) {
      console.error(error);
      this.setStateIfMounted({
        isConnecting: false,
        connectionStatus: "error",
        connectionMessage: t("webdavConnectionFailedLabel")
      });
    }
  };

  handleSignOut = async () => {
    this.setStateIfMounted({ isConnecting: true, connectionStatus: null, connectionMessage: "" });

    try {
      const response = await browser.runtime.sendMessage({ message: "signOutWebDAV" });
      if (!response) {
        this.setStateIfMounted({
          isConnecting: false,
          connectionStatus: "error",
          connectionMessage: t("webdavSignOutFailedLabel")
        });
        return;
      }

      this.setStateIfMounted({
        isConnecting: false,
        isSignedIn: false,
        signedInServerUrl: "",
        signedInUsername: "",
        serverUrl: "",
        username: "",
        password: "",
        connectionStatus: "info",
        connectionMessage: t("webdavSignOutSuccessLabel")
      });
      this.notifyStatus(false, "", "");
    } catch (error) {
      console.error(error);
      this.setStateIfMounted({
        isConnecting: false,
        connectionStatus: "error",
        connectionMessage: t("webdavSignOutFailedLabel")
      });
    }
  };

  renderStatus() {
    const { connectionStatus, connectionMessage } = this.state;
    if (!connectionStatus) return null;
    return <div className={`connection-status ${connectionStatus}`}>{connectionMessage}</div>;
  }

  renderSignedIn() {
    const { isConnecting, signedInServerUrl } = this.state;
    const httpWarning = isHttp(signedInServerUrl).warning;

    return (
      <div className="webdav-config signed-in">
        {httpWarning && (
          <div className="connection-status warning" role="alert">
            {t("webdavHttpWarningLabel")}
          </div>
        )}
        <div className="sign-out-section">
          <p className="signed-in-info">{t("webdavSignedInLabel", signedInServerUrl)}</p>
          <input
            type="button"
            value={t("signOutLabel")}
            onClick={this.handleSignOut}
            disabled={isConnecting}
          />
        </div>
        {this.renderStatus()}
      </div>
    );
  }

  renderForm() {
    const { serverUrl, username, password, isConnecting } = this.state;
    const httpWarning = isHttp(serverUrl).warning;

    return (
      <div className="webdav-config">
        {httpWarning && (
          <div className="connection-status warning" role="alert">
            {t("webdavHttpWarningLabel")}
          </div>
        )}

        <div className="form-group">
          <label htmlFor="webdav-server-url">{t("webdavServerUrlLabel")}</label>
          <input
            type="url"
            id="webdav-server-url"
            name="serverUrl"
            value={serverUrl}
            onChange={this.handleInputChange}
            placeholder={t("webdavServerUrlPlaceholder")}
            disabled={isConnecting}
          />
          <div className="caption">{t("webdavServerUrlCaptionLabel")}</div>
        </div>

        <div className="form-group">
          <label htmlFor="webdav-username">{t("webdavUsernameLabel")}</label>
          <input
            type="text"
            id="webdav-username"
            name="username"
            value={username}
            onChange={this.handleInputChange}
            placeholder={t("webdavUsernamePlaceholder")}
            disabled={isConnecting}
          />
        </div>

        <div className="form-group">
          <label htmlFor="webdav-password">{t("webdavPasswordLabel")}</label>
          <input
            type="password"
            id="webdav-password"
            name="password"
            value={password}
            onChange={this.handleInputChange}
            placeholder={t("webdavPasswordPlaceholder")}
            disabled={isConnecting}
          />
        </div>

        <div className="button-group">
          <input
            type="button"
            value={t("signInLabel")}
            onClick={this.handleSignIn}
            disabled={isConnecting || !serverUrl || !username || !password}
          />
        </div>

        {this.renderStatus()}
      </div>
    );
  }

  render() {
    const { isSignedIn } = this.state;
    return isSignedIn ? this.renderSignedIn() : this.renderForm();
  }
}
