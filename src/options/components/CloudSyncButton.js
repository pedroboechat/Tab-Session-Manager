import React, { Component } from "react";
import browser from "webextension-polyfill";
import { getSettings, setSettings } from "src/settings/settings";
import WebDAVConfig from "./WebDAVConfig";
import "../styles/webdav.scss";

export default class CloudSyncButton extends Component {
  constructor(props) {
    super(props);
    this.state = {
      provider: "google_drive", // default to Google Drive for backward compatibility
      isSignedIn: false,
      userInfo: null,
      showProviderSelector: false
    };
  }

  componentDidMount() {
    this.loadCurrentStatus();
  }

  async loadCurrentStatus() {
    try {
      // Check current provider and sign-in status
      const signedInEmail = getSettings("signedInEmail");
      const webdavSignedIn = getSettings("webdavSignedIn");
      const cloudProvider = getSettings("cloudProvider") || "google_drive";
      
      if (webdavSignedIn && cloudProvider === "webdav") {
        const serverUrl = getSettings("webdavServerUrl");
        this.setState({
          provider: "webdav",
          isSignedIn: true,
          userInfo: { serverUrl: serverUrl }
        });
      } else if (signedInEmail) {
        this.setState({
          provider: "google_drive",
          isSignedIn: true,
          userInfo: { email: signedInEmail }
        });
      } else {
        // Default to Google Drive if no provider is set
        this.setState({
          provider: "google_drive",
          isSignedIn: false,
          userInfo: null
        });
      }
    } catch (error) {
      console.error("Failed to load cloud sync status:", error);
    }
  }

  handleProviderChange = async (provider) => {
    // Save the selected provider to settings
    await setSettings("cloudProvider", provider);
    
    this.setState({ 
      provider: provider,
      showProviderSelector: false,
      isSignedIn: false,
      userInfo: null
    });
  };

  handleGoogleSignIn = async () => {
    try {
      const permissions = { origins: ["https://www.googleapis.com/"] };
      const isGranted = await browser.permissions.request(permissions);
      if (!isGranted) return;

      const isSucceeded = await browser.runtime.sendMessage({
        message: "signInGoogle"
      });
      
      if (isSucceeded) {
        const signedInEmail = getSettings("signedInEmail");
        this.setState({
          isSignedIn: true,
          userInfo: { email: signedInEmail },
          provider: "google_drive"
        });
      }
    } catch (error) {
      console.error("Google sign in failed:", error);
    }
  };

  handleGoogleSignOut = async () => {
    try {
      const isSucceeded = await browser.runtime.sendMessage({
        message: "signOutGoogle"
      });
      
      if (isSucceeded) {
        this.setState({
          isSignedIn: false,
          userInfo: null
        });
      }
    } catch (error) {
      console.error("Google sign out failed:", error);
    }
  };

  handleWebDAVSignIn = () => {
    // Update state immediately when WebDAV sign-in succeeds
    const serverUrl = getSettings("webdavServerUrl");
    this.setState({
      provider: "webdav",
      isSignedIn: true,
      userInfo: { serverUrl: serverUrl }
    });
  };

  handleWebDAVSignOut = () => {
    // Update state immediately when WebDAV sign-out succeeds
    this.setState({
      provider: "webdav",
      isSignedIn: false,
      userInfo: null
    });
  };

  renderProviderSelector() {
    const { provider, showProviderSelector } = this.state;
    
    if (!showProviderSelector) return null;

    return (
      <div className="provider-selector">
        <div className="provider-option">
          <input
            type="radio"
            id="provider-google"
            name="cloudProvider"
            value="google_drive"
            checked={provider === "google_drive"}
            onChange={() => this.handleProviderChange("google_drive")}
          />
          <label htmlFor="provider-google">
            <img src="/icons/google_signin.png" alt="Google Drive" className="provider-icon" />
            Google Drive
          </label>
        </div>
        <div className="provider-option">
          <input
            type="radio"
            id="provider-webdav"
            name="cloudProvider"
            value="webdav"
            checked={provider === "webdav"}
            onChange={() => this.handleProviderChange("webdav")}
          />
          <label htmlFor="provider-webdav">
            <img src="/icons/icon.png" alt="WebDAV" className="provider-icon" />
            WebDAV
          </label>
        </div>
      </div>
    );
  }

  renderGoogleDrive() {
    const { isSignedIn, userInfo } = this.state;

    if (isSignedIn) {
      return (
        <div className="google-drive-section signed-in">
          <p className="signed-in-info">
            {browser.i18n.getMessage("googleDriveSignedInLabel", userInfo.email)}
          </p>
          <input
            type="button"
            value={browser.i18n.getMessage("signOutLabel")}
            onClick={this.handleGoogleSignOut}
          />
        </div>
      );
    }

    return (
      <div className="google-drive-section">
        <a
          style={{ cursor: "pointer" }}
          onClick={this.handleGoogleSignIn}
          title={browser.i18n.getMessage("signInLabel")}
        >
          <img src="/icons/google_signin.png" alt={browser.i18n.getMessage("signInLabel")} />
        </a>
      </div>
    );
  }

  render() {
    const { provider, isSignedIn } = this.state;

    return (
      <div className="cloud-sync-button">
        <div className="provider-selection">
          <label>{browser.i18n.getMessage("cloudProviderLabel")}</label>
          <button
            className="provider-selector-button"
            onClick={() => this.setState({ showProviderSelector: !this.state.showProviderSelector })}
          >
            {provider === "google_drive" ? "Google Drive" : "WebDAV"}
            <span className="dropdown-arrow">▼</span>
          </button>
        </div>

        {this.renderProviderSelector()}

        {provider === "google_drive" && this.renderGoogleDrive()}
        
        {provider === "webdav" && (
          <WebDAVConfig
            onSignIn={this.handleWebDAVSignIn}
            onSignOut={this.handleWebDAVSignOut}
          />
        )}
      </div>
    );
  }
}
