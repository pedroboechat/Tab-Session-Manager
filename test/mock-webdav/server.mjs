#!/usr/bin/env node
/**
 * Local WebDAV mock used by the browser QA harness.
 *
 * It supports the subset the extension uses (PROPFIND/PROPPATCH/PUT/GET/DELETE),
 * Basic Auth, a JSONL request log, and switchable listing modes so the E2E specs
 * can simulate empty, partial, suspicious, malformed, and failing servers without
 * touching the network.
 *
 * Run it directly:
 *   node test/mock-webdav/server.mjs --port 0
 *
 * The process prints its real port and log path as `MOCK_WEBDAV_*` lines.
 * Tests can also import `startMockWebDAVServer()` and use the returned handle.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DAV_NAMESPACE = "DAV:";
const CUSTOM_NAMESPACE = "http://tab-session-manager/webdav/";
const MAX_BODY_BYTES = 20 * 1024 * 1024;
const MODES = new Set([
  "normal",
  "empty",
  "partial",
  "suspicious",
  "malformed",
  "truncated",
  "server-error"
]);
const FILE_PROPS = [
  "resourcetype",
  "displayname",
  "getlastmodified",
  "getcontentlength",
  "getcontenttype",
  "lastEditedTime",
  "tag",
  "tabsNumber",
  "windowsNumber",
  "id",
  "name",
  "date"
];
const CUSTOM_PROPS = new Set([
  "lastEditedTime",
  "tag",
  "tabsNumber",
  "windowsNumber",
  "id",
  "name",
  "date"
]);

const defaultOptions = () => ({
  host: "127.0.0.1",
  port: 0,
  username: "tester",
  password: "secret",
  mode: "normal",
  propfindStatus: 207,
  proppatchStatus: 207,
  propstat404: [],
  listLimit: null,
  omit: null,
  xmlPrefix: "d",
  logPath: null,
  statusOverrides: {}
});

const parseArgs = argv => {
  const options = defaultOptions();
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    if (!raw.startsWith("--")) continue;
    const [flag, inline] = raw.split(/=(.*)/s, 2);
    const value = inline !== undefined ? inline : argv[index + 1];
    const takeValue = () => {
      if (inline === undefined) index += 1;
      return value;
    };
    switch (flag) {
      case "--port":
        options.port = Number(takeValue());
        break;
      case "--host":
        options.host = takeValue();
        break;
      case "--username":
        options.username = takeValue();
        break;
      case "--password":
        options.password = takeValue();
        break;
      case "--mode":
        options.mode = takeValue();
        break;
      case "--log":
        options.logPath = path.resolve(takeValue());
        break;
      case "--propfind-status":
        options.propfindStatus = Number(takeValue());
        break;
      case "--proppatch-status":
        options.proppatchStatus = Number(takeValue());
        break;
      case "--propstat-404":
        options.propstat404 = String(takeValue())
          .split(",")
          .map(entry => entry.trim())
          .filter(Boolean);
        break;
      case "--list-limit":
        options.listLimit = Number(takeValue());
        break;
      case "--omit":
        options.omit = Number(takeValue());
        break;
      case "--xml-prefix":
        options.xmlPrefix = takeValue();
        break;
      case "--fail":
        for (const pair of String(takeValue()).split(",")) {
          const [method, status] = pair.split("=");
          if (method && status)
            options.statusOverrides[method.trim().toUpperCase()] = Number(status);
        }
        break;
      case "--put-status":
        options.statusOverrides.PUT = Number(takeValue());
        break;
      case "--get-status":
        options.statusOverrides.GET = Number(takeValue());
        break;
      case "--delete-status":
        options.statusOverrides.DELETE = Number(takeValue());
        break;
      case "--help":
      case "-h":
        printHelp();
        process.exit(0);
        break;
      default:
        throw new Error(`Unknown argument: ${flag}`);
    }
  }
  if (!MODES.has(options.mode)) {
    throw new Error(`Unknown mode "${options.mode}". Use one of: ${[...MODES].join(", ")}`);
  }
  return options;
};

const printHelp = () => {
  process.stdout.write(
    [
      "Usage: node test/mock-webdav/server.mjs [--port 0] [--mode normal]",
      "",
      "  --port <n>              Listen port; 0 picks a random port (default 0)",
      "  --host <addr>           Bind address (default 127.0.0.1)",
      "  --username <name>       Basic Auth username (default tester)",
      "  --password <pass>       Basic Auth password (default secret)",
      "  --mode <mode>           normal|empty|partial|suspicious|malformed|truncated|server-error",
      "  --propfind-status <n>   PROPFIND status; 207 or 200 (default 207)",
      "  --proppatch-status <n>  PROPPATCH status; use 500 to simulate failure",
      "  --propstat-404 <props>  Comma-separated props returned in a 404 propstat",
      "  --list-limit <n>        Return at most n files for any PROPFIND",
      "  --omit <n>              Omit n files in partial mode (default 1)",
      "  --xml-prefix <prefix>   Namespace prefix; use 'default' for DAV: as default",
      "  --fail PUT=500,...      Per-method status overrides",
      "  --log <file>            JSONL request log path",
      "",
      "Control API (no auth): GET /__mock__/health, POST /__mock__/config,",
      "POST /__mock__/seed, POST /__mock__/reset, GET /__mock__/requests"
    ].join("\n") + "\n"
  );
};

const escapeXml = value =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

const unescapeXml = value =>
  String(value)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

const encodeHref = pathname => pathname.split("/").map(encodeURIComponent).join("/");

const safeDecodePath = rawPath => {
  try {
    return decodeURIComponent(rawPath);
  } catch {
    return null;
  }
};

const readRequestBody = req =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });

const propsFromSession = (session, fallbackId) => ({
  lastEditedTime: session.lastEditedTime ?? "",
  tag: Array.isArray(session.tag) ? session.tag.join(",") : (session.tag ?? ""),
  tabsNumber: session.tabsNumber ?? "",
  windowsNumber: session.windowsNumber ?? "",
  id: session.id ?? fallbackId,
  name: session.name ?? "",
  date: session.date ?? ""
});

const propsFromProppatch = body => {
  const props = {};
  const pattern = /<([A-Za-z_][\w.-]*):([A-Za-z_][\w.-]*)(?:\s[^>]*)?>([\s\S]*?)<\/\1:\2>/g;
  let match;
  while ((match = pattern.exec(body)) !== null) {
    const namespacePrefix = match[1];
    const localName = match[2];
    if (!CUSTOM_PROPS.has(localName)) continue;
    if (!body.includes(`xmlns:${namespacePrefix}="${CUSTOM_NAMESPACE}"`)) continue;
    props[localName] = unescapeXml(match[3].trim());
  }
  return props;
};

const statusLine = status => {
  const text = http.STATUS_CODES[status] || "Unknown";
  return `HTTP/1.1 ${status} ${text}`;
};

const renderValue = (state, localName, value) => {
  if (localName === "resourcetype" && value === "collection") {
    return `<${state.davPrefix}resourcetype><${state.davPrefix}collection/></${state.davPrefix}resourcetype>`;
  }
  if (CUSTOM_PROPS.has(localName)) {
    return `<tsm:${localName}>${escapeXml(value)}</tsm:${localName}>`;
  }
  return `<${state.davPrefix}${localName}>${escapeXml(value)}</${state.davPrefix}${localName}>`;
};

const isPropFailed = (state, localName) => {
  const normalized = localName.toLowerCase();
  return (
    state.propstat404.has("*") ||
    state.propstat404.has(normalized) ||
    (state.propstat404.has("tsm") && CUSTOM_PROPS.has(localName)) ||
    (state.propstat404.has("dav") && !CUSTOM_PROPS.has(localName))
  );
};

const renderResponse = (
  state,
  { href, isCollection, name, lastModified, size, contentType, props }
) => {
  const values = isCollection
    ? {
        resourcetype: "collection",
        displayname: name,
        getlastmodified: lastModified,
        getcontentlength: 0,
        getcontenttype: "httpd/unix-directory",
        ...props
      }
    : {
        resourcetype: "",
        displayname: name,
        getlastmodified: lastModified,
        getcontentlength: size,
        getcontenttype: contentType,
        ...props
      };
  const ok = [];
  const failed = [];
  for (const localName of FILE_PROPS) {
    const hasValue = Object.prototype.hasOwnProperty.call(values, localName);
    if (!hasValue) continue;
    if (isPropFailed(state, localName)) {
      failed.push(localName);
    } else {
      ok.push(renderValue(state, localName, values[localName]));
    }
  }
  const propstats = [
    `<${state.davPrefix}propstat><${state.davPrefix}prop>${ok.join("")}</${state.davPrefix}prop><${state.davPrefix}status>${statusLine(200)}</${state.davPrefix}status></${state.davPrefix}propstat>`
  ];
  if (failed.length > 0) {
    const failedProps = failed.map(localName => renderValue(state, localName, "")).join("");
    propstats.push(
      `<${state.davPrefix}propstat><${state.davPrefix}prop>${failedProps}</${state.davPrefix}prop><${state.davPrefix}status>${statusLine(404)}</${state.davPrefix}status></${state.davPrefix}propstat>`
    );
  }
  return `<${state.davPrefix}response><${state.davPrefix}href>${escapeXml(
    encodeHref(href)
  )}</${state.davPrefix}href>${propstats.join("")}</${state.davPrefix}response>`;
};

const renderMultistatus = (state, responses) => {
  const open =
    state.davPrefixName === ""
      ? `<multistatus xmlns="${DAV_NAMESPACE}" xmlns:tsm="${CUSTOM_NAMESPACE}">`
      : `<${state.davPrefix}multistatus xmlns:${state.davPrefixName}="${DAV_NAMESPACE}" xmlns:tsm="${CUSTOM_NAMESPACE}">`;
  const close = state.davPrefixName === "" ? "</multistatus>" : `</${state.davPrefix}multistatus>`;
  return `<?xml version="1.0" encoding="utf-8"?>${open}${responses.join("")}${close}`;
};

const visibleFiles = (state, collection) => {
  let files = [...state.files.values()]
    .filter(file => {
      if (!file.path.startsWith(collection)) return false;
      return !file.path.slice(collection.length).includes("/");
    })
    .sort((left, right) => left.path.localeCompare(right.path));
  if (state.mode === "empty") return [];
  if (state.mode === "partial") {
    const omit = Number.isInteger(state.omit) && state.omit >= 0 ? state.omit : 1;
    return files.slice(0, Math.max(0, files.length - omit));
  }
  if (state.mode === "suspicious") {
    const defaultLimit = Math.max(1, Math.min(4, Math.floor(files.length * 0.4)));
    files = files.slice(0, defaultLimit);
  }
  if (Number.isInteger(state.listLimit) && state.listLimit >= 0) {
    return files.slice(0, state.listLimit);
  }
  return files;
};

const createState = options => {
  const useDefaultNamespace = options.xmlPrefix === "default" || options.xmlPrefix === "";
  return {
    ...options,
    davPrefix: useDefaultNamespace ? "" : `${options.xmlPrefix}:`,
    davPrefixName: useDefaultNamespace ? "" : options.xmlPrefix,
    propstat404: new Set(
      (options.propstat404 || []).map(entry => String(entry).split(":").pop().trim().toLowerCase())
    ),
    statusOverrides: { ...options.statusOverrides },
    files: new Map(),
    requests: [],
    logPath: options.logPath
  };
};

const logRequest = (state, entry) => {
  state.requests.push(entry);
  if (!state.logPath) return;
  try {
    fs.mkdirSync(path.dirname(state.logPath), { recursive: true });
    fs.appendFileSync(state.logPath, `${JSON.stringify(entry)}\n`);
  } catch (error) {
    process.stderr.write(`mock-webdav: could not write request log: ${error.message}\n`);
  }
};

const send = (res, status, body, contentType = "text/plain; charset=utf-8", extra = {}) => {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(status, {
    "Content-Type": contentType,
    "Content-Length": payload.length,
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "*",
    ...extra
  });
  res.end(payload);
  return status;
};

const sendJson = (res, status, value) =>
  send(res, status, JSON.stringify(value, null, 2), "application/json; charset=utf-8");

const checkAuth = (state, req) => {
  const header = req.headers.authorization || "";
  const match = header.match(/^Basic\s+(.+)$/i);
  if (!match) return false;
  let decoded;
  try {
    decoded = Buffer.from(match[1], "base64").toString("utf8");
  } catch {
    return false;
  }
  return decoded === `${state.username}:${state.password}`;
};

const handleControl = async (state, req, res, pathname) => {
  const action = pathname.slice("/__mock__/".length);
  if (req.method === "GET" && action === "health") {
    return sendJson(res, 200, {
      ok: true,
      port: state.port,
      mode: state.mode,
      files: [...state.files.keys()]
    });
  }
  if (req.method === "GET" && action === "requests") {
    return sendJson(res, 200, state.requests);
  }
  if (req.method === "POST" && action === "config") {
    const body = JSON.parse((await readRequestBody(req)).toString("utf8") || "{}");
    if (body.mode !== undefined) {
      if (!MODES.has(body.mode)) return sendJson(res, 400, { error: `unknown mode ${body.mode}` });
      state.mode = body.mode;
    }
    if (body.propstat404 !== undefined) {
      const entries = Array.isArray(body.propstat404)
        ? body.propstat404
        : String(body.propstat404).split(",");
      state.propstat404 = new Set(
        entries.map(entry => String(entry).split(":").pop().trim().toLowerCase()).filter(Boolean)
      );
    }
    if (body.listLimit !== undefined) state.listLimit = body.listLimit;
    if (body.omit !== undefined) state.omit = body.omit;
    if (body.propfindStatus !== undefined) state.propfindStatus = Number(body.propfindStatus);
    if (body.proppatchStatus !== undefined) state.proppatchStatus = Number(body.proppatchStatus);
    if (body.statusOverrides !== undefined) {
      state.statusOverrides = { ...state.statusOverrides, ...body.statusOverrides };
    }
    return sendJson(res, 200, { ok: true, mode: state.mode });
  }
  if (req.method === "POST" && action === "seed") {
    const body = JSON.parse((await readRequestBody(req)).toString("utf8") || "{}");
    const entries = Array.isArray(body) ? body : body.files || [];
    for (const entry of entries) {
      const filePath = String(entry.path || `/dav/${entry.id}.json`);
      const fileBody =
        typeof entry.body === "string" ? entry.body : JSON.stringify(entry.body ?? {}, null, 2);
      state.files.set(filePath, {
        path: filePath,
        body: Buffer.from(fileBody),
        contentType: entry.contentType || "application/json",
        lastModified: Date.parse(entry.lastModified || "") || Date.now(),
        props: { ...(entry.props || {}) }
      });
    }
    return sendJson(res, 200, { ok: true, fileCount: state.files.size });
  }
  if (req.method === "POST" && action === "reset") {
    state.files.clear();
    state.requests = [];
    state.mode = "normal";
    state.propstat404 = new Set();
    state.statusOverrides = {};
    state.listLimit = null;
    state.omit = null;
    state.propfindStatus = 207;
    state.proppatchStatus = 207;
    return sendJson(res, 200, { ok: true });
  }
  return sendJson(res, 404, { error: "unknown control endpoint" });
};

const handleWebDAV = async (state, req, res, url) => {
  const pathname = safeDecodePath(url.pathname);
  if (pathname === null) return send(res, 400, "invalid path");
  const override = state.statusOverrides[req.method];
  if (override) return send(res, override, `mock ${req.method} failure`);
  if (!checkAuth(state, req)) {
    return send(res, 401, "unauthorized", "text/plain; charset=utf-8", {
      "WWW-Authenticate": 'Basic realm="mock-webdav"'
    });
  }

  if (req.method === "OPTIONS") {
    return send(res, 204, "", "text/plain; charset=utf-8", {
      "Access-Control-Allow-Methods": "OPTIONS, PROPFIND, PROPPATCH, PUT, GET, DELETE",
      "Access-Control-Allow-Headers":
        "Authorization, Content-Type, Depth, If-Match, If-None-Match, Destination, Overwrite",
      DAV: "1, 2"
    });
  }

  if (req.method === "PROPFIND") {
    if (state.mode === "server-error") return send(res, 500, "mock listing failure");
    const collection = pathname.endsWith("/") ? pathname : `${pathname}/`;
    const responses = [];
    const collectionHref = collection;
    responses.push(
      renderResponse(state, {
        href: collectionHref,
        isCollection: true,
        name: collection.split("/").filter(Boolean).pop() || "dav",
        lastModified: new Date().toUTCString(),
        size: 0,
        contentType: "httpd/unix-directory",
        props: {}
      })
    );
    const depth = String(req.headers.depth || "1");
    if (depth !== "0") {
      for (const file of visibleFiles(state, collection)) {
        responses.push(
          renderResponse(state, {
            href: file.path,
            isCollection: false,
            name: path.posix.basename(file.path),
            lastModified: new Date(file.lastModified).toUTCString(),
            size: file.body.length,
            contentType: file.contentType,
            props: file.props
          })
        );
      }
    }
    if (state.mode === "malformed") {
      const body = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>';
      return send(res, state.propfindStatus, body, "application/xml; charset=utf-8");
    }
    const body = renderMultistatus(state, responses);
    if (state.mode === "truncated") {
      res.writeHead(state.propfindStatus, {
        "Content-Type": "application/xml; charset=utf-8",
        "Content-Length": Buffer.byteLength(body),
        "Access-Control-Allow-Origin": "*"
      });
      res.write(body.slice(0, Math.floor(body.length / 2)));
      res.destroy();
      return state.propfindStatus;
    }
    return send(res, state.propfindStatus, body, "application/xml; charset=utf-8");
  }

  if (req.method === "PROPPATCH") {
    if (state.proppatchStatus >= 400) {
      return send(res, state.proppatchStatus, "mock proppatch failure");
    }
    const body = (await readRequestBody(req)).toString("utf8");
    const existing = state.files.get(pathname);
    if (existing) existing.props = { ...existing.props, ...propsFromProppatch(body) };
    const response = `<${state.davPrefix}response><${state.davPrefix}href>${escapeXml(
      encodeHref(pathname)
    )}</${state.davPrefix}href><${state.davPrefix}propstat><${state.davPrefix}prop/><${
      state.davPrefix
    }status>${statusLine(200)}</${state.davPrefix}status></${state.davPrefix}propstat></${
      state.davPrefix
    }response>`;
    const payload = renderMultistatus(state, [response]);
    return send(res, state.proppatchStatus, payload, "application/xml; charset=utf-8");
  }

  if (req.method === "PUT") {
    const body = await readRequestBody(req);
    const isNew = !state.files.has(pathname);
    let props = {};
    try {
      const session = JSON.parse(body.toString("utf8"));
      props = propsFromSession(session, path.posix.basename(pathname).replace(/\.json$/i, ""));
    } catch {
      props = {};
    }
    state.files.set(pathname, {
      path: pathname,
      body,
      contentType: req.headers["content-type"] || "application/json",
      lastModified: Date.now(),
      props
    });
    return send(res, isNew ? 201 : 204, "", "text/plain; charset=utf-8");
  }

  if (req.method === "GET" || req.method === "HEAD") {
    const file = state.files.get(pathname);
    if (!file) return send(res, 404, "not found");
    if (req.method === "HEAD") {
      const status = send(res, 200, "", file.contentType);
      return status;
    }
    return send(res, 200, file.body, file.contentType);
  }

  if (req.method === "DELETE") {
    if (!state.files.has(pathname)) return send(res, 404, "not found");
    state.files.delete(pathname);
    return send(res, 204, "");
  }

  return send(res, 405, "method not allowed", "text/plain; charset=utf-8", {
    Allow: "OPTIONS, PROPFIND, PROPPATCH, PUT, GET, HEAD, DELETE"
  });
};

const buildHandler = state => async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
  let status = 500;
  try {
    if (url.pathname.startsWith("/__mock__/")) {
      status = await handleControl(state, req, res, url.pathname);
    } else {
      status = await handleWebDAV(state, req, res, url);
    }
  } catch (error) {
    process.stderr.write(`mock-webdav: ${error.stack || error.message}\n`);
    if (!res.headersSent) status = send(res, 500, `mock error: ${error.message}`);
  }
  logRequest(state, {
    time: new Date().toISOString(),
    method: req.method,
    origin: url.origin,
    path: url.pathname,
    search: url.search,
    depth: req.headers.depth || null,
    authorized: checkAuth(state, req),
    mode: state.mode,
    status
  });
};

export const startMockWebDAVServer = async (rawOptions = {}) => {
  const options = { ...defaultOptions(), ...rawOptions };
  if (!MODES.has(options.mode)) throw new Error(`Unknown mode "${options.mode}"`);
  const state = createState(options);
  const server = http.createServer(buildHandler(state));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  state.port = address.port;
  if (!state.logPath) {
    state.logPath = path.resolve(
      REPO_ROOT,
      "test/.qa",
      `mock-webdav-requests-${address.port}.jsonl`
    );
  }
  fs.mkdirSync(path.dirname(state.logPath), { recursive: true });
  const handle = {
    server,
    state,
    port: address.port,
    host: options.host,
    url: `http://${options.host}:${address.port}`,
    logPath: state.logPath,
    close: () =>
      new Promise((resolve, reject) => {
        server.close(error => (error ? reject(error) : resolve()));
        server.closeAllConnections?.();
      })
  };
  return handle;
};

const isMain =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href ===
    pathToFileURL(fileURLToPath(import.meta.url)).href;

if (isMain) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const handle = await startMockWebDAVServer(options);
    process.stdout.write(`MOCK_WEBDAV_PORT=${handle.port}\n`);
    process.stdout.write(`MOCK_WEBDAV_URL=${handle.url}\n`);
    process.stdout.write(`MOCK_WEBDAV_LOG=${handle.logPath}\n`);
    process.stdout.write(
      `MOCK_WEBDAV_READY ${JSON.stringify({
        port: handle.port,
        url: handle.url,
        logPath: handle.logPath,
        mode: handle.state.mode
      })}\n`
    );
    const shutdown = () => {
      handle.close().finally(() => process.exit(0));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  } catch (error) {
    process.stderr.write(`mock-webdav: ${error.stack || error.message}\n`);
    process.exit(1);
  }
}
