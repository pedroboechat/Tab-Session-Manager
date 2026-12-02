# WebDAV Cloud Sync

Tab Session Manager (TSM) can sync sessions through your own WebDAV server. This
page explains setup, the security model, sync behavior, and how to troubleshoot
problems. TSM does not run a sync server. You choose the server, you control the
account, and session data goes only to the server you configure.

> **Back up first.** Export or otherwise back up your sessions before enabling
> cloud sync on this device, and before enabling it on any new device. Sync is
> last-write-wins, so one side's changes can overwrite the other. Remote
> deletion (`syncRemoteDeletions`) is opt-in, and when enabled it is destructive
> and applies without a per-deletion confirmation.

## Setup

You need a WebDAV endpoint that supports `PROPFIND`, `PUT`, `GET`, `DELETE`, and
`PROPPATCH` with HTTP Basic Authentication.

### Nextcloud

1. In Nextcloud, open **Files** and create a folder for TSM, for example
   `TabSessionManager`.
2. Open **Settings > Security > App passwords** (or the equivalent in your
   version) and create a dedicated app password. Use this instead of your main
   account password, especially if two-factor authentication is enabled.
3. In TSM, open **Settings > Cloud sync**, choose **WebDAV**, and enter:
   - **Server URL**: `https://your-host/remote.php/dav/files/YOUR_USERNAME/TabSessionManager/`
     (older servers also accept `https://your-host/remote.php/webdav/TabSessionManager/`)
   - **Username**: your Nextcloud username
   - **Password**: the app password from step 2
4. Click **Sign in**. Approve the browser permission prompt for the server host.
   TSM tests the connection before saving credentials.

### Generic WebDAV server

1. Create an empty collection (folder) on the server for TSM.
2. Enter the full URL to that collection, including the trailing path segment.
   TSM appends `/` if you omit it.
3. Enter the Basic Auth username and password, then click **Sign in**.

A missing scheme is treated as `https://`. An explicit `http://` is kept as
entered and shows a warning. Userinfo in the URL (`user:pass@host`) is rejected;
put the credentials in the form fields instead.

## Use a dedicated folder

Point TSM at an empty folder that nothing else uses. TSM lists every entry in the
configured collection and treats files shaped like a session (a UUID filename or
TSM session metadata) as its own. If you share the folder with unrelated data,
TSM may ignore files, fetch and reject them, or otherwise behave in ways you did
not intend. Keeping the folder dedicated keeps sync predictable and makes manual
cleanup safe.

## HTTPS and plain HTTP

TSM speaks HTTP Basic Authentication. On `https://` URLs, the browser encrypts
the request, so credentials and session data are protected in transit by TLS.
On `http://` URLs, nothing is encrypted. Basic Authentication only Base64-encodes
the username and password; Base64 is not encryption. Anyone who can observe the
network can read the credentials and the session payload, and can modify traffic.
TSM allows HTTP with a visible warning, but you should use HTTPS unless you fully
trust the network and the server.

## Credential storage

WebDAV credentials (server URL, username, password) are saved in the browser's
extension storage for the TSM extension on that device. They are stored as plain
text, not encrypted at rest by TSM. Anyone with access to the browser profile,
its storage files, or a profile backup can read them.

Credentials are not included in session exports. Session export writes session
data only; it does not write settings or credentials.

Use a dedicated app password or token per device so you can revoke one device
without changing your main account password. See the rotation note below.

## Permissions

TSM declares optional host access to `https://*/*` and `http://*/*`, then asks
the browser for permission for the specific origin you enter (scheme plus
hostname; the port is omitted because Firefox match patterns cannot include one).
The browser shows a native prompt. If you deny it, sign-in stops with an error.

The granted host permission persists in the browser. Signing out clears the
stored WebDAV credentials but does not revoke the host permission. Revoke it in
the browser's extension settings if you no longer want TSM to reach that origin.

## `syncRemoteDeletions` is opt-in

Deleting a session locally removes it from the cloud on the next sync. That
local-to-remote direction is part of normal sync and is not controlled by the
toggle.

Deleting a session on another device and removing it from the cloud does not
delete your local copy. The `syncRemoteDeletions` setting is off by default, so
remote deletions leave local sessions alone. Turn it on if you want deletions
made elsewhere to propagate here.

When enabled, TSM deletes a local session only when all of these hold:

- at least one successful sync has completed for this server and account;
- the session is in the sync ledger and has not been edited since it was last
  synced;
- the session is not in the current cloud listing;
- the session was not just queued for a local-to-remote deletion;
- the provider returned a complete listing.

There is no per-deletion confirmation prompt. Once the toggle is on, a
qualifying sync pass deletes the local sessions immediately; the toggle itself
is the confirmation. This applies to manual sync and to auto-sync, including
when the popup is closed. A per-deletion confirmation would require a
pending-deletion state shared between the background sync, auto-sync, and popup,
so it is not implemented. To review remote deletions before applying them, leave
the toggle off, sync, compare the local and cloud contents, and delete
intentionally. Export sessions first if you want a local backup before turning
the toggle on.

When the toggle is on, a complete but empty or shrunken listing is treated as
authoritative: if you delete the files directly on the server, the next sync
deletes the matching ledgered local sessions. When the toggle is off, TSM keeps
the conservative guard instead: an empty listing, or a ledger of four or more
sessions with fewer than half of them present, is treated as suspicious and
nothing is deleted.

Incomplete, failed, or malformed listings always abort the pass regardless of the
toggle. If anything looks wrong, TSM deletes nothing.

## Last-write-wins and limitations

Sync is per session and compares `lastEditedTime`. There is no field-level merge
and no conflict copy.

- If the cloud copy is newer than the local copy, TSM downloads and imports it.
- If the local copy changed since the last sync and is newer than the cloud copy,
  TSM uploads it.
- If both changed, the version with the larger `lastEditedTime` wins for that
  session. The losing version is not preserved.

Because timestamps come from each device's clock, significant clock skew can make
a write look older or newer than it really is. Keep device clocks reasonably in
sync. Two devices editing the same session at nearly the same time can lose one
side's changes.

TSM uploads a session as `<sessionId>.json`, then writes metadata with
`PROPPATCH`. If the metadata write fails, a later `GET` can still recover session
metadata from the file body. Files that are not valid TSM sessions are ignored.

## Residual risk: a partial listing that looks complete

TSM guards against obviously bad listings. When `syncRemoteDeletions` is off
(the default), after a successful initial sync it aborts when the listing is
empty, and it aborts when a ledger of four or more sessions suddenly has fewer
than half of its sessions present. It also marks a listing incomplete when
metadata cannot be recovered for some entries.

That guard is a heuristic. A server can return a structurally valid `207
Multi-Status` response that is silently missing some folders or files while
looking complete to the client. TSM cannot distinguish that from a genuine set of
remote deletions. Turning `syncRemoteDeletions` on accepts this residual risk: a
structurally complete empty or shrunken listing is trusted, so such a listing
could delete local sessions that still exist on the server. This is the main
reason remote deletion is opt-in. Leave the toggle off unless you trust the
server to return complete listings.

## Troubleshooting

- **401 Unauthorized**: wrong username or password, or a main password was used
  where an app password is required. Sign in again with an app password. A 401
  during sync also clears the stored WebDAV credentials and signs you out.
- **403 Forbidden**: the account cannot write to the folder, or the WebDAV path
  is wrong.
- **404 Not Found**: the URL does not point at an existing collection. Check the
  path, including the folder name.
- **405 or failed connection test**: the endpoint does not allow `PROPFIND`, or
  it is not a WebDAV endpoint.
- **Sync error badge, empty listing**: with `syncRemoteDeletions` off, the server
  returned no usable sessions and TSM refuses to treat this as "everything was
  deleted" and aborts. With the toggle on, a complete empty listing is treated as
  real remote deletions and the matching local sessions are removed.
- **Permission denied**: the native host permission prompt was declined. Click
  Sign in again and approve it, or grant access in the browser's extension
  settings.
- **HTTP warning**: the URL starts with `http://`. Switch to `https://` if the
  server supports it.
- **Certificate errors**: the server's TLS certificate is not trusted by the
  browser. Fix the certificate rather than bypassing the warning.

## Architecture (developer notes)

The WebDAV path is split so the destructive sync decisions stay testable without
a browser:

- `src/common/webdavUrl.js`: URL normalization, validation, HTTP detection, and
  the permission origin (no port).
- `src/common/webdavAuthHeader.js`: Basic Auth header encoding.
- `src/common/webdavXml.js` and the native/offscreen parser: restricted XML
  parsing for `PROPFIND` responses.
- `src/common/webdavClient.js`: injectable client for `listFiles`,
  `uploadSession`, `downloadFile`, `deleteFile`, and `testConnection`. It builds
  `<sessionId>.json` names, sends `PROPFIND` with `Depth: 1`, validates hrefs and
  filenames, caps response size, and enforces session payload validation.
- `src/background/webdavAPIs.js`: singleton adapter that injects `fetch` and the
  PROPFIND parser.
- `src/background/webdavAuth.js`: sign-in, connection test, permission request,
  sign-out, and status. Sign-in tests credentials before storing them and starts
  an initial sync.
- `src/background/webdavCredentials.js`: plain-text credential storage adapter
  over extension settings.
- `src/background/cloudProviders.js`: provider dispatch between Google Drive and
  WebDAV.
- `src/common/cloudSyncEngine.js` and `src/common/cloudSyncPlan.js`: the
  provider-agnostic decision ladder, ledger, suspicious-list guard, and the
  opt-in remote-deletion rule.

Unit tests cover the URL helpers, auth header, XML parsing, client, sync plan,
sync state, and engine. They run without a browser. Browser end-to-end automation
is tracked separately and is not implied by the unit suites.

## Credential artifacts and rotation

The plain-text password can appear in places that hold request or profile data:

- the browser profile's extension storage and profile backups;
- browser developer tools when request headers are inspected;
- any local tooling that reads the profile directory.

If a device or profile is lost or shared, treat the WebDAV credential as exposed.
To rotate:

1. Revoke the old app password or token on the WebDAV server.
2. In TSM, sign out of WebDAV. This clears the stored credentials but leaves the
   host permission and sync ledger in place.
3. Sign in again with the new app password.

Rotating on the server first means the old credential stops working even if a
copy remains locally.

## Known QA gap

The native permission prompt shown by `browser.permissions.request` is not automated by the current browser end-to-end tests. Automated runs pre-grant or
stub host access, so the real prompt text, denial path, and browser-specific
behavior still need a manual check. Do not read an automated pass as proof that
the prompt itself works.
