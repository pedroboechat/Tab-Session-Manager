import React, { Component } from "react";
import browser from "webextension-polyfill";
import { getSettings } from "src/settings/settings";

export default class WebDAVConfig extends Component {
  constructor(props) {
    super(props);
    this.state = {
      serverUrl: "",
      username: "",
      password: "",
      isConnecting: false,
      connectionStatus: null,
      isSignedIn: false,
      signedInServerUrl: ""
    };
    this.loadCurrentStatus();
  }

  async loadCurrentStatus() {
    try {
      // Get current WebDAV status from background script
      const response = await browser.runtime.sendMessage({ message: "getWebDAVStatus" });
      if (response) {
        this.setState({
          isSignedIn: response.isSignedIn,
          signedInServerUrl: response.serverUrl || ""
        });
      }
    } catch (error) {
      console.error("Failed to load WebDAV status:", error);
    }
  }

  handleInputChange = (event) => {
    const { name, value } = event.target;
    this.setState({ [name]: value, connectionStatus: null });
  };

  handleSignIn = async () => {
    const { serverUrl, username, password } = this.state;
    
    if (!serverUrl || !username || !password) {
      this.setState({ connectionStatus: "error", connectionMessage: "Please fill in all fields" });
      return;
    }

    this.setState({ isConnecting: true, connectionStatus: null });

    try {
      // Request permissions for the WebDAV server
      const permissions = { origins: [`${new URL(serverUrl).origin}/*`] };
      const isGranted = await browser.permissions.request(permissions);
      
      if (!isGranted) {
        this.setState({ 
          isConnecting: false, 
          connectionStatus: "error", 
          connectionMessage: "Permission denied for WebDAV server" 
        });
        return;
      }

      // Test connection and sign in
      const response = await browser.runtime.sendMessage({
        message: "signInWebDAV",
        serverUrl: serverUrl,
        username: username,
        password: password
      });

      if (response) {
        this.setState({ 
          isConnecting: false, 
          isSignedIn: true,
          signedInServerUrl: serverUrl,
          connectionStatus: "success",
          connectionMessage: "Successfully connected and signed in to WebDAV"
        });
        
        // Notify parent component of successful sign-in
        if (this.props.onSignIn) {
          this.props.onSignIn();
        }
      } else {
        this.setState({ 
          isConnecting: false, 
          connectionStatus: "error", 
          connectionMessage: "Connection failed. Please check your credentials and server URL."
        });
      }
    } catch (error) {
      console.error("WebDAV connection and sign in failed:", error);
      this.setState({ 
        isConnecting: false, 
        connectionStatus: "error", 
        connectionMessage: "Connection failed: " + error.message
      });
    }
  };

  handleSignOut = async () => {
    this.setState({ isConnecting: true });

    try {
      const response = await browser.runtime.sendMessage({ message: "signOutWebDAV" });
      
      if (response) {
        this.setState({ 
          isConnecting: false, 
          isSignedIn: false,
          signedInServerUrl: "",
          serverUrl: "",
          username: "",
          password: "",
          connectionStatus: "info",
          connectionMessage: "Successfully signed out from WebDAV"
        });
        
        // Notify parent component of successful sign-out
        if (this.props.onSignOut) {
          this.props.onSignOut();
        }
      } else {
        this.setState({ 
          isConnecting: false, 
          connectionStatus: "error", 
          connectionMessage: "Sign out failed. Please try again."
        });
      }
    } catch (error) {
      console.error("WebDAV sign out failed:", error);
      this.setState({ 
        isConnecting: false, 
        connectionStatus: "error", 
        connectionMessage: "Sign out failed: " + error.message
      });
    }
  };

  render() {
    const { serverUrl, username, password, isConnecting, connectionStatus, connectionMessage, isSignedIn, signedInServerUrl } = this.state;

    if (isSignedIn) {
      return (
        <div className="webdav-config signed-in">
          <div className="sign-out-section">
            <p className="signed-in-info">
              {browser.i18n.getMessage("webdavSignedInLabel", signedInServerUrl)}
            </p>
            <input
              type="button"
              value={browser.i18n.getMessage("signOutLabel")}
              onClick={this.handleSignOut}
              disabled={isConnecting}
            />
          </div>
          {connectionStatus && (
            <div className={`connection-status ${connectionStatus}`}>
              {connectionMessage}
            </div>
          )}
        </div>
      );
    }

    return (
      <div className="webdav-config">
        <div className="form-group">
          <label htmlFor="webdav-server-url">
            {browser.i18n.getMessage("webdavServerUrlLabel")}
          </label>
          <input
            type="url"
            id="webdav-server-url"
            name="serverUrl"
            value={serverUrl}
            onChange={this.handleInputChange}
            placeholder={browser.i18n.getMessage("webdavServerUrlPlaceholder")}
            disabled={isConnecting}
          />
          <div className="caption">
            {browser.i18n.getMessage("webdavServerUrlCaptionLabel")}
          </div>
        </div>

        <div className="form-group">
          <label htmlFor="webdav-username">
            {browser.i18n.getMessage("webdavUsernameLabel")}
          </label>
          <input
            type="text"
            id="webdav-username"
            name="username"
            value={username}
            onChange={this.handleInputChange}
            placeholder={browser.i18n.getMessage("webdavUsernamePlaceholder")}
            disabled={isConnecting}
          />
        </div>

        <div className="form-group">
          <label htmlFor="webdav-password">
            {browser.i18n.getMessage("webdavPasswordLabel")}
          </label>
          <input
            type="password"
            id="webdav-password"
            name="password"
            value={password}
            onChange={this.handleInputChange}
            placeholder={browser.i18n.getMessage("webdavPasswordPlaceholder")}
            disabled={isConnecting}
          />
        </div>

        <div className="button-group">
          <input
            type="button"
            value={browser.i18n.getMessage("signInLabel")}
            onClick={this.handleSignIn}
            disabled={isConnecting || !serverUrl || !username || !password}
          />
        </div>

        {connectionStatus && (
          <div className={`connection-status ${connectionStatus}`}>
            {connectionMessage}
          </div>
        )}
      </div>
    );
  }
}
