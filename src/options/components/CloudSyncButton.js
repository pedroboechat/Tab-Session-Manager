import React, { Component } from "react";
import browser from "webextension-polyfill";
import { getSettings, setSettings } from "src/settings/settings";
import {
  getProviderStatus,
  nextProviderStatus,
  updateProviderStatus
} from "src/common/cloudSyncButtonState.js";
import { PROVIDER_LIST, PROVIDER_TYPES, getProviderLabel } from "src/common/providerMeta.js";
import WebDAVConfig from "./WebDAVConfig";
import "../styles/webdav.scss";

const t = (key, replacements) => browser.i18n.getMessage(key, replacements);

export default class CloudSyncButton extends Component {
  constructor(props) {
    super(props);
    this.state = {
      status: getProviderStatus({}),
      showProviderSelector: false,
      error: null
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

  async loadStatus() {
    const settings = {
      cloudProvider: getSettings("cloudProvider"),
      signedInEmail: getSettings("signedInEmail"),
      webdavSignedIn: getSettings("webdavSignedIn"),
      webdavServerUrl: getSettings("webdavServerUrl"),
      webdavUsername: getSettings("webdavUsername")
    };

    let status = getProviderStatus(settings);

    try {
      const webdavStatus = await browser.runtime.sendMessage({ message: "getWebDAVStatus" });
      if (webdavStatus) {
        status = updateProviderStatus(status, PROVIDER_TYPES.WEBDAV, {
          signedIn: Boolean(webdavStatus.isSignedIn),
          serverUrl: webdavStatus.serverUrl || null,
          username: webdavStatus.username || null
        });
      }
    } catch (error) {
      console.error(error);
    }

    this.setStateIfMounted({ status });
  }

  handleProviderChange = async provider => {
    this.setStateIfMounted(current => ({
      status: nextProviderStatus(current.status, provider),
      showProviderSelector: false,
      error: null
    }));

    try {
      await setSettings("cloudProvider", provider);
    } catch (error) {
      console.error(error);
    }
  };

  handleWebDAVStatusChange = webdavStatus => {
    this.setStateIfMounted(current => ({
      status: updateProviderStatus(current.status, PROVIDER_TYPES.WEBDAV, webdavStatus)
    }));
  };

  handleGoogleSignIn = async () => {
    this.setStateIfMounted({ error: null });

    try {
      const isGranted = await browser.permissions.request({
        origins: ["https://www.googleapis.com/"]
      });
      if (!isGranted) return;

      const isSucceeded = await browser.runtime.sendMessage({ message: "signInGoogle" });
      if (!isSucceeded) {
        this.setStateIfMounted({ error: t("cloudSignInFailedLabel") });
        return;
      }

      const email = getSettings("signedInEmail");
      this.setStateIfMounted(current => ({
        status: updateProviderStatus(current.status, PROVIDER_TYPES.GOOGLE_DRIVE, {
          signedIn: true,
          email: email || null
        }),
        error: null
      }));
    } catch (error) {
      console.error(error);
      this.setStateIfMounted({ error: t("cloudSignInFailedLabel") });
    }
  };

  handleGoogleSignOut = async () => {
    this.setStateIfMounted({ error: null });

    try {
      const isSucceeded = await browser.runtime.sendMessage({ message: "signOutGoogle" });
      if (!isSucceeded) {
        this.setStateIfMounted({ error: t("cloudSignOutFailedLabel") });
        return;
      }

      this.setStateIfMounted(current => ({
        status: updateProviderStatus(current.status, PROVIDER_TYPES.GOOGLE_DRIVE, {
          signedIn: false,
          email: null
        }),
        error: null
      }));
    } catch (error) {
      console.error(error);
      this.setStateIfMounted({ error: t("cloudSignOutFailedLabel") });
    }
  };

  renderProviderSelector() {
    const { status, showProviderSelector } = this.state;
    if (!showProviderSelector) return null;

    return (
      <div className="provider-selector">
        {PROVIDER_LIST.map(provider => (
          <div className="provider-option" key={provider.type}>
            <input
              type="radio"
              id={`provider-${provider.type}`}
              name="cloudProvider"
              value={provider.type}
              checked={status.activeProvider === provider.type}
              onChange={() => this.handleProviderChange(provider.type)}
            />
            <label htmlFor={`provider-${provider.type}`}>
              <img src={provider.icon} alt={provider.label} className="provider-icon" />
              {provider.label}
            </label>
          </div>
        ))}
      </div>
    );
  }

  renderGoogleDrive(googleStatus) {
    if (googleStatus.signedIn) {
      return (
        <div className="google-drive-section signed-in">
          <p className="signed-in-info">
            {t("googleDriveSignedInLabel", googleStatus.email || "")}
          </p>
          <input type="button" value={t("signOutLabel")} onClick={this.handleGoogleSignOut} />
        </div>
      );
    }

    return (
      <div className="google-drive-section">
        <a style={{ cursor: "pointer" }} onClick={this.handleGoogleSignIn} title={t("signInLabel")}>
          <img src="/icons/google_signin.png" alt={t("signInLabel")} />
        </a>
      </div>
    );
  }

  render() {
    const { status, error, showProviderSelector } = this.state;
    const activeProvider = status.activeProvider;

    return (
      <div className="cloud-sync-button">
        <div className="cloud-sync-warning" role="note">
          {t("cloudSyncBackupWarningLabel")}
        </div>

        <div className="provider-selection">
          <label>{t("cloudProviderLabel")}</label>
          <button
            className="provider-selector-button"
            onClick={() => this.setStateIfMounted({ showProviderSelector: !showProviderSelector })}
          >
            {getProviderLabel(activeProvider)}
            <span className="dropdown-arrow">{"\u25BC"}</span>
          </button>
        </div>

        {this.renderProviderSelector()}

        {error && <div className="connection-status error">{error}</div>}

        {activeProvider === PROVIDER_TYPES.GOOGLE_DRIVE &&
          this.renderGoogleDrive(status.providers[PROVIDER_TYPES.GOOGLE_DRIVE])}

        {activeProvider === PROVIDER_TYPES.WEBDAV && (
          <WebDAVConfig
            status={status.providers[PROVIDER_TYPES.WEBDAV]}
            onStatusChange={this.handleWebDAVStatusChange}
          />
        )}
      </div>
    );
  }
}
