/**
 * Google Drive API client.
 *
 * Pure/injectable: every network dependency is supplied by the caller
 * (`fetchImpl`, `getAccessToken`, `now`), so the module can be unit-tested
 * without a browser or the extension polyfill.
 *
 * List results use the typed contract shared with the sync engine:
 *   { ok, complete, files, reason }
 * `complete` is true only when every page was fetched successfully and Drive
 * did not report `incompleteSearch`. Any failed page aborts with `ok:false`.
 */
import { isValidTSMSession } from "./sessionValidation.js";
import { sliceTextByBytes } from "./sliceTextByBytes.js";

const DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files";
const USERINFO_URL = "https://www.googleapis.com/oauth2/v1/userinfo";

const isAuthStatus = status => status === 401 || status === 403;
const isServerStatus = status => typeof status === "number" && status >= 500;

const isAuthText = value => {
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

/**
 * Map an HTTP status and optional parsed body onto a stable reason string.
 * The sync engine treats reasons containing "auth"/"unauthor"/"token" as a
 * sign-in problem; everything else is a generic list/request failure.
 */
export const getGoogleFailureReason = (status, body) => {
  if (isAuthStatus(status)) return "unauthorized";
  if (isServerStatus(status)) return "server_error";
  if (status === 404) return "not_found";

  const bodyCode = getBodyErrorCode(body);
  if (isAuthStatus(Number(bodyCode))) return "unauthorized";
  if (isServerStatus(Number(bodyCode))) return "server_error";
  if (bodyCode !== null) return "api_error";
  if (body && typeof body === "object" && body.error) return "api_error";

  return "request_failed";
};

export class GoogleClientError extends Error {
  constructor(reason, { status = null } = {}) {
    super(reason);
    this.name = "GoogleClientError";
    this.reason = reason;
    this.code = reason;
    this.status = status;
  }
}

const getThrownReason = error => {
  if (error && typeof error === "object") {
    if (typeof error.reason === "string" && error.reason !== "") return error.reason;
    if (typeof error.code === "string" && isAuthText(error.code)) return error.code;
    if (typeof error.message === "string" && isAuthText(error.message)) return "unauthorized";
  }
  return "request_failed";
};

const toClientError = error => {
  if (error instanceof GoogleClientError) return error;
  return new GoogleClientError(getThrownReason(error), {
    status: typeof error?.status === "number" ? error.status : null
  });
};

const normalizeFile = file => {
  if (!file || typeof file !== "object") return null;
  const sourceAppProperties =
    file.appProperties && typeof file.appProperties === "object" ? file.appProperties : {};

  let tag = [];
  if (Array.isArray(sourceAppProperties.tag)) {
    tag = sourceAppProperties.tag.filter(value => typeof value === "string");
  } else if (typeof sourceAppProperties.tag === "string" && sourceAppProperties.tag !== "") {
    tag = sourceAppProperties.tag.split(",");
  }

  return {
    ...file,
    appProperties: { ...sourceAppProperties, tag }
  };
};

const createFailure = reason => ({
  ok: false,
  complete: false,
  files: [],
  reason
});

/**
 * Create a Drive client.
 *
 * @param {Object} deps
 * @param {Function} deps.fetchImpl      fetch-compatible implementation
 * @param {() => Promise<string>} deps.getAccessToken
 * @param {() => number} [deps.now]
 */
export const createGoogleClient = ({ fetchImpl, getAccessToken, now = () => Date.now() } = {}) => {
  const doFetch = (...args) => fetchImpl(...args);

  const resolveAccessToken = async () => {
    try {
      const accessToken = await getAccessToken();
      if (typeof accessToken !== "string" || accessToken === "") {
        throw new GoogleClientError("unauthorized");
      }
      return accessToken;
    } catch (error) {
      throw toClientError(error);
    }
  };

  const readJson = async response => {
    try {
      return await response.json();
    } catch {
      return null;
    }
  };

  const throwForResponse = async (response, body) => {
    const reason = getGoogleFailureReason(response?.status, body);
    throw new GoogleClientError(reason, { status: response?.status ?? null });
  };

  /**
   * List every file in the app data folder, following `nextPageToken`.
   * A failed page never returns a partial complete list.
   */
  const listFiles = async () => {
    const files = [];
    let pageToken = "";
    let incompleteSearch = false;
    let pages = 0;

    while (true) {
      let accessToken;
      try {
        accessToken = await resolveAccessToken();
      } catch (error) {
        return createFailure(toClientError(error).reason);
      }

      const params = {
        spaces: "appDataFolder",
        fields: [
          "files/id",
          "files/name",
          "files/appProperties/lastEditedTime",
          "files/appProperties/tag",
          "nextPageToken",
          "incompleteSearch"
        ].join(","),
        pageSize: 1000
      };
      if (pageToken) params.pageToken = pageToken;

      const url = `${DRIVE_FILES_URL}?${new URLSearchParams(params)}`;
      const headers = { Authorization: `Bearer ${accessToken}` };

      let response;
      try {
        response = await doFetch(url, { headers });
      } catch {
        return createFailure("request_failed");
      }

      const result = await readJson(response);

      if (!response || response.ok !== true) {
        return createFailure(getGoogleFailureReason(response?.status, result));
      }
      if (result && result.error) {
        return createFailure(getGoogleFailureReason(response.status, result));
      }

      if (result?.incompleteSearch === true) incompleteSearch = true;
      if (Array.isArray(result?.files)) {
        for (const file of result.files) {
          const normalized = normalizeFile(file);
          if (normalized) files.push(normalized);
        }
      }

      const nextPageToken = typeof result?.nextPageToken === "string" ? result.nextPageToken : "";
      if (nextPageToken === "") break;

      pages += 1;
      if (pages > 10000) return createFailure("pagination_aborted");
      pageToken = nextPageToken;
    }

    if (incompleteSearch) {
      return {
        ok: true,
        complete: false,
        files,
        reason: "incomplete_search",
        incompleteSearch: true
      };
    }

    return { ok: true, complete: true, files, reason: null };
  };

  const uploadSession = async (session, fileId = "") => {
    const accessToken = await resolveAccessToken();
    const metadata = {
      name: session.id,
      appProperties: {
        id: session.id,
        name: sliceTextByBytes(session.name, 115),
        date: session.date,
        lastEditedTime: session.lastEditedTime,
        tag: sliceTextByBytes(session.tag.join(","), 115),
        tabsNumber: session.tabsNumber,
        windowsNumber: session.windowsNumber
      },
      mimeType: "application/json"
    };
    if (!fileId) metadata.parents = ["appDataFolder"];

    const file = new Blob([JSON.stringify(session)], { type: "application/json" });
    const form = new FormData();
    form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
    form.append("file", file);

    const url = `${DRIVE_UPLOAD_URL}${fileId ? `/${fileId}` : ""}?uploadType=multipart`;
    const init = {
      method: fileId ? "PATCH" : "POST",
      headers: new Headers({ Authorization: `Bearer ${accessToken}` }),
      body: form
    };

    let response;
    try {
      response = await doFetch(url, init);
    } catch {
      throw new GoogleClientError("request_failed");
    }

    const result = await readJson(response);
    if (!response || response.ok !== true) {
      await throwForResponse(response, result);
    }
    if (result && result.error) {
      await throwForResponse(response, result);
    }
    return result;
  };

  const downloadFile = async fileId => {
    const accessToken = await resolveAccessToken();
    const params = { alt: "media" };
    const url = `${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}?${new URLSearchParams(params)}`;
    const headers = { Authorization: `Bearer ${accessToken}` };

    let response;
    try {
      response = await doFetch(url, { headers });
    } catch {
      throw new GoogleClientError("request_failed");
    }

    const result = await readJson(response);
    if (!response || response.ok !== true) {
      await throwForResponse(response, result);
    }
    if (result && result.error) {
      await throwForResponse(response, result);
    }
    if (!isValidTSMSession(result)) {
      throw new GoogleClientError("invalid_payload", { status: response.status });
    }
    return result;
  };

  const deleteFile = async fileId => {
    const accessToken = await resolveAccessToken();
    const url = `${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}`;
    const headers = { Authorization: `Bearer ${accessToken}` };

    let response;
    try {
      response = await doFetch(url, { method: "DELETE", headers });
    } catch {
      throw new GoogleClientError("request_failed");
    }

    // Deleting an already-deleted file is idempotent.
    if (response && response.status === 404) {
      return { ok: true, alreadyDeleted: true };
    }

    const result = await readJson(response);
    if (!response || response.ok !== true) {
      await throwForResponse(response, result);
    }
    if (result && result.error) {
      await throwForResponse(response, result);
    }
    return { ok: true, alreadyDeleted: false };
  };

  void now;

  return {
    listFiles,
    uploadSession,
    downloadFile,
    deleteFile
  };
};
