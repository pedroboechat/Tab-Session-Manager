---
title: Privacy Policy
---

# Privacy Policy of Tab Session Manager

**Effective Date: March 31, 2020**

## 1. Introduction

This page describes the Privacy Policy that applies to all information collected or submitted when you install or use Tab Session Manager ("TSM").

The TSM is owned and operated by [Sienori](https://github.com/sienori) - a developer from Japan (referred to herein as "we", "us", or "our"). We take the protection of your personal data very seriously and will always offer you the TSM and its functionality with your privacy in mind.

## 2. User information handled by the TSM

### Session data

You can use the TSM to save open windows and tabs.
Session data includes page title, URL, access date, tab order, etc.  
**Session data is stored only on local storage and never sent to an external server** unless you have enabled the "Cloud sync" function. When Cloud sync is enabled with WebDAV, session data is sent to the WebDAV server you choose and configure. TSM does not operate that server.

### Setting data

You can change the settings on settings page of the TSM to customize the TSM behavior.  
**Setting data is stored only on local storage and never sent to an external server.**

## 3. External service

The TSM uses external services in the following cases:

### When using the "Cloud sync" function

If you enable "Cloud sync" function, you can sync session data between different computers using Google Drive.  
In that case,

- TSM saves Google login information (email address) on local storage.
- TSM saves session data in the Google Drive App Folder. This data cannot be accessed by other apps or us.

TSM uses Google APIs in accordance with Google API policies.  
[Google API User Data Policy](https://developers.google.com/terms/api-services-user-data-policy)

Please refer to the following link for Google's privacy policy.  
[Google Privacy Policy](https://policies.google.com/privacy)

### When using "Cloud sync" with WebDAV

If you choose WebDAV as the Cloud sync provider, you supply the URL of a WebDAV
server that you control or trust. TSM does not operate any sync server. When
WebDAV sync is enabled, session data is sent to and stored on that user-chosen server, and the server's own privacy and retention practices apply.

- TSM stores the WebDAV server URL, username, and password in local extension
  storage on your device. The password is stored in plain text, not encrypted by
  TSM. These credentials are not included in session exports.
- If the WebDAV URL uses plain HTTP, credentials and session data are sent without
  transport encryption and can be intercepted or modified by anyone on the
  network (a man-in-the-middle). Use HTTPS. Basic Authentication only Base64
  encodes credentials; that is not encryption.
- Syncing a local deletion to the cloud is part of normal sync. Deleting local
  sessions because they were removed from the cloud is opt-in through the
  `syncRemoteDeletions` setting, which is off by default.

The WebDAV server is not operated by us, so we cannot control or vouch for how it
stores or logs your data. Review that provider's policies before enabling sync.

### When using the "Import URL list" function

You can import the list of URLs as a session using "Import URL list" function.
In that case, Google's API is used to get the favicon of the imported URL.

### When accessing external sites

TSM includes links to external sites.
When accessing external sites, the privacy policy of each site is applied.

### Download and use the extension with Firefox or Chrome

The TSM is hosted on addons.mozilla.org(AMO) and the Chrome Web Store.
Please refer to the links below for information on which data is collected if you download the extension or during the regular updates.

[Firefox Privacy Policy](https://www.mozilla.org/en-US/privacy/firefox/)  
[Google Privacy Policy](https://www.google.com/policies/privacy/)

## 4. Contact us

If you have questions about this Privacy Policy, please contact us at the address below:

Email: [sienori.firefox+tsmpp@gmail.com](sienori.firefox+tsmpp@gmail.com)

## 5. Changes to Privacy Policy

We may update this Privacy Policy and when we do, we will also revise the "Effective Date" at the top of the Privacy Policy.
