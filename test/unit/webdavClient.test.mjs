import { test } from "node:test";
import assert from "node:assert/strict";

import {
  createWebDAVClient,
  WebDAVClientError,
  PROPFIND_BODY,
  MAX_RESPONSE_BYTES
} from "../../src/common/webdavClient.js";
import {
  mapPropfindRecords,
  parsePropfindDocument,
  DAV_NAMESPACE,
  CUSTOM_NAMESPACE
} from "../../src/common/webdavXml.js";
import { encodeBasicAuth } from "../../src/common/webdavAuthHeader.js";
import { isFileListSuspicious } from "../../src/common/cloudSyncPlan.js";

const UUID = "123e4567-e89b-12d3-a456-426614174000";
const OTHER_UUID = "223e4567-e89b-12d3-a456-426614174000";
const BASE_URL = "https://dav.example.com/dav/";
const OK = "HTTP/1.1 200 OK";

const makeSession = (overrides = {}) => ({
  id: UUID,
  name: "Work",
  date: 1700000000000,
  lastEditedTime: 1700000000100,
  windows: {},
  tabsNumber: 2,
  tag: ["userSaved"],
  ...overrides
});

const prop = (namespaceURI, localName, value, status = OK) => ({
  namespaceURI,
  localName,
  value,
  status
});
const dav = (localName, value, status) => prop(DAV_NAMESPACE, localName, value, status);
const tsm = (localName, value, status) => prop(CUSTOM_NAMESPACE, localName, value, status);
const record = (href, props) => ({ href, props });

const customRecord = ({ fileName = UUID, sessionId = UUID, tag = "userSaved" } = {}) =>
  record(`/dav/${fileName}.json`, [
    dav("getlastmodified", "Wed, 01 Jan 2025 00:00:00 GMT"),
    dav("getcontentlength", "100"),
    tsm("id", sessionId),
    tsm("lastEditedTime", "1700000000100"),
    tsm("tag", tag),
    tsm("tabsNumber", "2"),
    tsm("windowsNumber", "1")
  ]);

const bareRecord = (fileName = UUID, href = `/dav/${fileName}.json`) =>
  record(href, [
    dav("getlastmodified", "Wed, 01 Jan 2025 00:00:00 GMT"),
    dav("getcontentlength", "100")
  ]);

const makeResponse = ({ status = 200, body = "", headers = {} } = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  statusText: String(status),
  headers: {
    get: name => {
      const value = headers[String(name).toLowerCase()];
      return value === undefined ? null : value;
    }
  },
  async text() {
    return typeof body === "string" ? body : JSON.stringify(body);
  },
  async json() {
    return typeof body === "string" ? JSON.parse(body) : body;
  }
});

const makeFetch = handler => {
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    const request = {
      url,
      method: init.method || "GET",
      headers: init.headers || {},
      body: init.body
    };
    requests.push(request);
    return handler(request, requests);
  };
  return { fetchImpl, requests };
};

const makeParser =
  (records, { throwOn } = {}) =>
  xmlText => {
    if (typeof throwOn === "function" && throwOn(xmlText)) {
      throw new Error("WebDAV XML parsing error");
    }
    return mapPropfindRecords(records);
  };

const makeClient = ({
  records = [],
  handler = () => makeResponse({ status: 207, body: "<d:multistatus/>" }),
  credentials = { serverUrl: BASE_URL, username: "user", password: "pass" },
  parserOptions
} = {}) => {
  const { fetchImpl, requests } = makeFetch(handler);
  const client = createWebDAVClient({
    fetchImpl,
    getCredentials: () => credentials,
    parsePropfind: makeParser(records, parserOptions)
  });
  return { client, requests };
};

// ---------------------------------------------------------------------------
// Adversarial XML mock server
//
// The dependency-free XML reader below builds a namespace-aware fake DOM from
// the raw response body, so the client tests exercise the real
// `parsePropfindDocument` walker instead of hand-built prop records. It only
// supports the well-formed PROPFIND subset used by these tests; truncated or
// unbalanced XML throws, mimicking a parsererror document.
// ---------------------------------------------------------------------------

const XML_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

const decodeXmlEntities = text =>
  text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => XML_ENTITIES[name]);

const splitXmlName = name => {
  const separator = name.indexOf(":");
  if (separator === -1) return { prefix: "", localName: name };
  return { prefix: name.slice(0, separator), localName: name.slice(separator + 1) };
};

const readXmlAttributes = raw => {
  const attributes = {};
  const pattern = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = pattern.exec(raw)) !== null) {
    attributes[match[1]] = match[2] ?? match[3];
  }
  return attributes;
};

const collectXmlElements = (scope, namespaceURI, localName) => {
  const matches = [];
  const visit = node => {
    const namespaceMatches = namespaceURI === "*" || node.namespaceURI === namespaceURI;
    if (namespaceMatches && node.localName === localName) matches.push(node);
    for (const child of node.children) visit(child);
  };
  visit(scope);
  return matches;
};

const makeXmlDocument = root => {
  const attachTraversal = node => {
    node.getElementsByTagNameNS = (namespaceURI, localName) =>
      collectXmlElements(node, namespaceURI, localName);
    node.getElementsByTagName = localName => collectXmlElements(node, "*", localName);
    for (const child of node.children) attachTraversal(child);
  };
  attachTraversal(root);

  return {
    documentElement: root,
    getElementsByTagNameNS: (namespaceURI, localName) =>
      collectXmlElements(root, namespaceURI, localName),
    getElementsByTagName: localName => collectXmlElements(root, "*", localName)
  };
};

const parseXmlDocument = xmlText => {
  if (typeof xmlText !== "string") throw new Error("WebDAV XML parsing error");
  const source = xmlText.replace(/<\?[\s\S]*?\?>/g, "");
  const tagPattern =
    /<(\/?)([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)((?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;

  const documentRoot = {
    localName: "#document",
    namespaceURI: null,
    children: [],
    textContent: ""
  };
  const stack = [{ node: documentRoot, namespaces: {} }];
  let cursor = 0;
  let match;

  const appendText = text => {
    if (text === "") return;
    stack[stack.length - 1].node.textContent += decodeXmlEntities(text);
  };

  while ((match = tagPattern.exec(source)) !== null) {
    appendText(source.slice(cursor, match.index));
    cursor = tagPattern.lastIndex;

    const [, closing, qualifiedName, rawAttributes, selfClosing] = match;
    const { prefix, localName } = splitXmlName(qualifiedName);

    if (closing) {
      const entry = stack.pop();
      if (!entry || entry.node.localName !== localName) {
        throw new Error("WebDAV XML parsing error");
      }
      continue;
    }

    const parent = stack[stack.length - 1];
    const namespaces = { ...parent.namespaces };
    for (const [name, value] of Object.entries(readXmlAttributes(rawAttributes))) {
      if (name === "xmlns") namespaces[""] = value;
      else if (name.startsWith("xmlns:")) namespaces[name.slice("xmlns:".length)] = value;
    }

    const namespaceURI = prefix ? namespaces[prefix] : (namespaces[""] ?? null);
    if (prefix && namespaceURI === undefined) {
      throw new Error("WebDAV XML parsing error");
    }

    const node = { localName, namespaceURI, children: [], textContent: "" };
    parent.node.children.push(node);
    if (!selfClosing) stack.push({ node, namespaces });
  }

  appendText(source.slice(cursor));
  if (stack.length !== 1 || documentRoot.children.length !== 1) {
    throw new Error("WebDAV XML parsing error");
  }
  return makeXmlDocument(documentRoot.children[0]);
};

const xmlMultistatus = (
  inner,
  { davPrefix = "d", customPrefix = "tsm", defaultNamespace = false } = {}
) => {
  const namespaces = defaultNamespace
    ? `xmlns="DAV:" xmlns:${customPrefix}="${CUSTOM_NAMESPACE}"`
    : `xmlns:${davPrefix}="DAV:" xmlns:${customPrefix}="${CUSTOM_NAMESPACE}"`;
  const root = defaultNamespace ? "multistatus" : `${davPrefix}:multistatus`;
  return `<?xml version="1.0" encoding="utf-8"?><${root} ${namespaces}>${inner}</${root}>`;
};

const xmlFileResponse = ({
  davPrefix = "d",
  customPrefix = "tsm",
  defaultNamespace = false,
  href = `/dav/${UUID}.json`,
  sessionId = UUID,
  lastEditedTime = "1700000000100",
  tag = "userSaved",
  metadataStatus = "200 OK"
} = {}) => {
  const dav = name => (defaultNamespace ? name : `${davPrefix}:${name}`);
  const tsm = name => `${customPrefix}:${name}`;
  return [
    `<${dav("response")}>`,
    `<${dav("href")}>${href}</${dav("href")}>`,
    `<${dav("propstat")}><${dav("prop")}>`,
    `<${dav("getlastmodified")}>Wed, 01 Jan 2025 00:00:00 GMT</${dav("getlastmodified")}>`,
    `<${dav("getcontentlength")}>100</${dav("getcontentlength")}>`,
    `<${dav("getcontenttype")}>application/json</${dav("getcontenttype")}>`,
    `<${tsm("id")}>${sessionId}</${tsm("id")}>`,
    `</${dav("prop")}><${dav("status")}>HTTP/1.1 200 OK</${dav("status")}></${dav("propstat")}>`,
    `<${dav("propstat")}><${dav("prop")}>`,
    `<${tsm("lastEditedTime")}>${lastEditedTime}</${tsm("lastEditedTime")}>`,
    `<${tsm("tag")}>${tag}</${tsm("tag")}>`,
    `</${dav("prop")}><${dav("status")}>HTTP/1.1 ${metadataStatus}</${dav("status")}></${dav("propstat")}>`,
    `</${dav("response")}>`
  ].join("");
};

const xmlListing = (sessionIds, options = {}) =>
  xmlMultistatus(
    sessionIds
      .map(sessionId => xmlFileResponse({ ...options, sessionId, href: `/dav/${sessionId}.json` }))
      .join(""),
    options
  );

const makeXmlClient = ({ propfindBody, status = 207, handler, parserCalls = null } = {}) => {
  const { fetchImpl, requests } = makeFetch(
    handler || (() => makeResponse({ status, body: propfindBody }))
  );
  const client = createWebDAVClient({
    fetchImpl,
    getCredentials: () => ({ serverUrl: BASE_URL, username: "user", password: "pass" }),
    parsePropfind: xmlText => {
      if (parserCalls) parserCalls.push(xmlText);
      return parsePropfindDocument(parseXmlDocument(xmlText));
    }
  });
  return { client, requests };
};

test("listFiles sends the exact hardened PROPFIND request", async () => {
  const { client, requests } = makeClient({ records: [customRecord()] });
  const result = await client.listFiles();

  assert.equal(result.ok, true);
  assert.equal(result.complete, true);
  assert.equal(requests.length, 1);

  const [request] = requests;
  assert.equal(request.method, "PROPFIND");
  assert.equal(request.url, BASE_URL);
  assert.equal(request.headers.Depth, "1");
  assert.equal(request.headers["Content-Type"], "application/xml");
  assert.equal(request.headers.Authorization, encodeBasicAuth("user", "pass"));
  assert.equal(request.body, PROPFIND_BODY);

  assert.match(PROPFIND_BODY, /<d:propfind xmlns:d="DAV:"/);
  assert.match(PROPFIND_BODY, /xmlns:tsm="http:\/\/tab-session-manager\/webdav\/"/);
  for (const name of [
    "resourcetype",
    "displayname",
    "getlastmodified",
    "getcontentlength",
    "getcontenttype"
  ]) {
    assert.match(PROPFIND_BODY, new RegExp(`<d:${name}/>`));
  }
  for (const name of [
    "lastEditedTime",
    "tag",
    "tabsNumber",
    "windowsNumber",
    "id",
    "name",
    "date"
  ]) {
    assert.match(PROPFIND_BODY, new RegExp(`<tsm:${name}/>`));
  }
});

test("listFiles accepts 207 and 200 only when the body parses", async () => {
  const body = xmlMultistatus(xmlFileResponse());
  for (const status of [207, 200]) {
    const { client } = makeXmlClient({ status, propfindBody: body });
    const result = await client.listFiles();
    assert.equal(result.ok, true, `status ${status}`);
    assert.equal(result.complete, true, `status ${status}`);
    assert.equal(result.files.length, 1, `status ${status}`);
  }

  const malformed = makeXmlClient({ status: 200, propfindBody: "not xml" });
  const result = await malformed.client.listFiles();
  assert.equal(result.ok, false);
  assert.equal(result.complete, false);
  assert.deepEqual(result.files, []);
  assert.equal(result.reason, "malformed_xml");
});

test("listFiles accepts arbitrary XML prefixes and a default namespace", async () => {
  const variants = [
    { davPrefix: "d", customPrefix: "tsm" },
    { davPrefix: "D", customPrefix: "T" },
    { davPrefix: "x", customPrefix: "meta" },
    { defaultNamespace: true, customPrefix: "custom" }
  ];

  for (const variant of variants) {
    const body = xmlMultistatus(xmlFileResponse(variant), variant);
    const { client } = makeXmlClient({ propfindBody: body });
    const result = await client.listFiles();
    const label = JSON.stringify(variant);

    assert.equal(result.ok, true, label);
    assert.equal(result.complete, true, label);
    assert.equal(result.files.length, 1, label);
    assert.equal(result.files[0].name, UUID, label);
    assert.equal(result.files[0].id, `${UUID}.json`, label);
    assert.equal(result.files[0].appProperties.id, UUID, label);
    assert.deepEqual(result.files[0].appProperties.tag, ["userSaved"], label);
    assert.equal(result.files[0].appProperties.lastEditedTime, 1700000000100, label);
  }
});

test("404 propstat entries are ignored and trigger the metadata fallback", async () => {
  const remoteSession = makeSession({ tag: ["work"], lastEditedTime: 1700000000200 });
  const body = xmlMultistatus(xmlFileResponse({ metadataStatus: "404 Not Found", tag: "bogus" }));
  const { client, requests } = makeXmlClient({
    handler: request =>
      request.method === "PROPFIND"
        ? makeResponse({ status: 207, body })
        : makeResponse({ status: 200, body: remoteSession })
  });

  const result = await client.listFiles();

  assert.equal(result.ok, true);
  assert.equal(result.complete, true);
  assert.equal(result.files.length, 1);
  assert.equal(result.files[0].metadataUnknown, false);
  assert.deepEqual(result.files[0].appProperties.tag, ["work"]);
  assert.equal(result.files[0].appProperties.lastEditedTime, 1700000000200);

  const gets = requests.filter(request => request.method === "GET");
  assert.equal(gets.length, 1);
  assert.equal(gets[0].url, `${BASE_URL}${UUID}.json`);
});

test("DOCTYPE and ENTITY declarations are rejected before the parser runs", async () => {
  const declarations = [
    `<!DOCTYPE multistatus [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><d:multistatus xmlns:d="DAV:"/>`,
    `<d:multistatus xmlns:d="DAV:"><!ENTITY xxe "boom"></d:multistatus>`,
    `<!doctype multistatus><d:multistatus xmlns:d="DAV:"/>`
  ];

  for (const body of declarations) {
    const parserCalls = [];
    const { client, requests } = makeXmlClient({ propfindBody: body, parserCalls });
    const result = await client.listFiles();

    assert.equal(result.ok, false);
    assert.equal(result.complete, false);
    assert.deepEqual(result.files, []);
    assert.equal(result.reason, "unsafe_xml");
    assert.equal(parserCalls.length, 0);
    assert.equal(requests.length, 1);
  }
});

test("a well-formed empty listing is complete and suspicious only with a ledger", async () => {
  const body = `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:"/>`;
  const { client } = makeXmlClient({ propfindBody: body });
  const result = await client.listFiles();

  assert.equal(result.ok, true);
  assert.equal(result.complete, true);
  assert.deepEqual(result.files, []);
  assert.equal(
    isFileListSuspicious(result.files, {
      hasCompletedInitialSync: true,
      syncedFiles: { [UUID]: 1700000000000 }
    }),
    true
  );
});

test("a connection closed mid-response is a typed incomplete failure", async () => {
  const brokenResponse = {
    ...makeResponse({ status: 207, body: "" }),
    text: async () => {
      throw new TypeError("terminated");
    }
  };
  const closed = makeXmlClient({ handler: () => brokenResponse });
  const closedResult = await closed.client.listFiles();
  assert.equal(closedResult.ok, false);
  assert.equal(closedResult.complete, false);
  assert.deepEqual(closedResult.files, []);
  assert.equal(closedResult.reason, "malformed_xml");

  const truncated = makeXmlClient({
    propfindBody: `<d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/${UUID}.json</d:href>`
  });
  const truncatedResult = await truncated.client.listFiles();
  assert.equal(truncatedResult.ok, false);
  assert.equal(truncatedResult.complete, false);
  assert.deepEqual(truncatedResult.files, []);
  assert.equal(truncatedResult.reason, "malformed_xml");
});

const uuidAt = index => `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

test("partial, extra-file, and small-ledger listings reach the suspicious-list heuristic", async () => {
  const ids = Array.from({ length: 10 }, (_, index) => uuidAt(index));
  const state = {
    hasCompletedInitialSync: true,
    syncedFiles: Object.fromEntries(ids.map(id => [id, 1])),
    removedQueue: []
  };

  const partial = await makeXmlClient({
    propfindBody: xmlListing(ids.slice(0, 4))
  }).client.listFiles();
  assert.equal(partial.ok, true);
  assert.equal(partial.complete, true);
  assert.equal(partial.files.length, 4);
  assert.equal(isFileListSuspicious(partial.files, state), true);

  const extraIds = [...ids.slice(0, 4), uuidAt(100), uuidAt(101), uuidAt(102)];
  const withExtras = await makeXmlClient({
    propfindBody: xmlListing(extraIds)
  }).client.listFiles();
  assert.equal(withExtras.files.length, 7);
  assert.equal(isFileListSuspicious(withExtras.files, state), true);

  const smallLedger = {
    hasCompletedInitialSync: true,
    syncedFiles: Object.fromEntries(ids.slice(0, 3).map(id => [id, 1])),
    removedQueue: []
  };
  const small = await makeXmlClient({
    propfindBody: xmlListing(ids.slice(0, 1))
  }).client.listFiles();
  assert.equal(isFileListSuspicious(small.files, smallLedger), false);
});

test("listFiles maps the custom tsm:id to file.name and keeps the basename as file.id", async () => {
  const { client } = makeClient({
    records: [customRecord({ fileName: UUID, sessionId: OTHER_UUID })]
  });
  const result = await client.listFiles();

  assert.equal(result.files.length, 1);
  assert.equal(result.files[0].name, OTHER_UUID);
  assert.equal(result.files[0].id, `${UUID}.json`);
  assert.equal(result.files[0].appProperties.id, OTHER_UUID);
  assert.deepEqual(result.files[0].appProperties.tag, ["userSaved"]);
});

test("listFiles ignores non-json and non-uuid unrelated records", async () => {
  const { client, requests } = makeClient({
    records: [
      record("/dav/notes.txt", [tsm("id", UUID), tsm("lastEditedTime", "1"), tsm("tag", "")]),
      record("/dav/readme.json", [
        tsm("id", "not-a-uuid"),
        tsm("lastEditedTime", "1"),
        tsm("tag", "")
      ])
    ]
  });
  const result = await client.listFiles();

  assert.equal(result.ok, true);
  assert.deepEqual(result.files, []);
  assert.equal(requests.length, 1);
});

test("listFiles recovers missing custom metadata with one fallback GET per pass", async () => {
  const remoteSession = makeSession({ tag: ["work"], lastEditedTime: 1700000000200 });
  const { client, requests } = makeClient({
    records: [bareRecord(), bareRecord()],
    handler: request =>
      request.method === "PROPFIND"
        ? makeResponse({ status: 207, body: "<d:multistatus/>" })
        : makeResponse({ status: 200, body: remoteSession })
  });

  const result = await client.listFiles();

  assert.equal(result.ok, true);
  assert.equal(result.complete, true);
  assert.equal(result.files.length, 2);
  assert.equal(result.files[0].metadataUnknown, false);
  assert.deepEqual(result.files[0].appProperties.tag, ["work"]);
  assert.equal(result.files[0].appProperties.lastEditedTime, 1700000000200);

  const gets = requests.filter(request => request.method === "GET");
  assert.equal(gets.length, 1);
  assert.equal(gets[0].url, `${BASE_URL}${UUID}.json`);
});

test("a failed fallback GET marks metadata unknown and excludes the pass", async () => {
  const { client, requests } = makeClient({
    records: [bareRecord()],
    handler: request =>
      request.method === "PROPFIND"
        ? makeResponse({ status: 207, body: "<d:multistatus/>" })
        : makeResponse({ status: 500, body: "boom" })
  });

  const result = await client.listFiles();

  assert.equal(result.ok, true);
  assert.equal(result.complete, false);
  assert.equal(result.reason, "metadata_unknown");
  assert.equal(result.files.length, 1);
  assert.equal(result.files[0].metadataUnknown, true);
  assert.equal(result.files[0].appProperties, null);
  assert.equal(requests.filter(request => request.method === "GET").length, 1);
});

test("non-TSM JSON is ignored, including UUID-named unrelated JSON", async () => {
  for (const body of [{ hello: "world" }, [1, 2, 3], "not-json{"]) {
    const { client } = makeClient({
      records: [bareRecord()],
      handler: request =>
        request.method === "PROPFIND"
          ? makeResponse({ status: 207, body: "<d:multistatus/>" })
          : makeResponse({ status: 200, body })
    });

    const result = await client.listFiles();
    assert.equal(result.ok, true);
    assert.deepEqual(result.files, []);
  }
});

test("traversal hrefs are rejected without any out-of-base request", async () => {
  for (const href of ["/dav/../../etc/passwd.json", "/dav/%2e%2e%2fetc%2fpasswd.json"]) {
    const { client, requests } = makeClient({
      records: [bareRecord("passwd", href)],
      handler: request =>
        request.method === "PROPFIND"
          ? makeResponse({ status: 207, body: "<d:multistatus/>" })
          : makeResponse({ status: 200, body: makeSession() })
    });

    const result = await client.listFiles();
    assert.deepEqual(result.files, []);
    assert.equal(requests.length, 1);
    assert.ok(requests.every(request => request.url.startsWith(BASE_URL)));
    assert.ok(requests.every(request => !request.url.includes("etc/passwd")));
  }
});

test("listFiles rejects a 500 and malformed or unsafe XML", async () => {
  const failing = makeClient({
    records: [customRecord()],
    handler: () => makeResponse({ status: 500, body: "boom" })
  });
  const failure = await failing.client.listFiles();
  assert.equal(failure.ok, false);
  assert.equal(failure.reason, "server_error");

  const unsafe = makeClient({
    records: [customRecord()],
    handler: () => makeResponse({ status: 207, body: "<!DOCTYPE x><x/>" })
  });
  const unsafeResult = await unsafe.client.listFiles();
  assert.equal(unsafeResult.ok, false);
  assert.equal(unsafeResult.reason, "unsafe_xml");

  const malformed = makeClient({
    records: [customRecord()],
    handler: () => makeResponse({ status: 207, body: "not xml" }),
    parserOptions: { throwOn: () => true }
  });
  const malformedResult = await malformed.client.listFiles();
  assert.equal(malformedResult.ok, false);
  assert.equal(malformedResult.reason, "malformed_xml");
});

test("listFiles rejects an oversized PROPFIND response", async () => {
  const { client } = makeClient({
    records: [customRecord()],
    handler: () =>
      makeResponse({
        status: 207,
        body: "x",
        headers: { "content-length": String(MAX_RESPONSE_BYTES + 1) }
      })
  });
  const result = await client.listFiles();
  assert.equal(result.ok, false);
  assert.equal(result.reason, "response_too_large");
});

test("listFiles rejects an oversized actual body without Content-Length", async () => {
  const { client } = makeClient({
    records: [customRecord()],
    handler: () =>
      makeResponse({
        status: 207,
        body: "x".repeat(MAX_RESPONSE_BYTES + 1)
      })
  });
  const result = await client.listFiles();
  assert.equal(result.ok, false);
  assert.equal(result.reason, "response_too_large");
});

test("uploadSession PUTs JSON and PROPPATCHes escaped metadata", async () => {
  const session = makeSession({ name: "A <script> & 'quote'", tag: ["<&>"] });
  const { client, requests } = makeClient({
    records: [],
    handler: request =>
      request.method === "PUT"
        ? makeResponse({ status: 201, body: "" })
        : makeResponse({ status: 200, body: "" })
  });

  const result = await client.uploadSession(session);

  assert.deepEqual(result, { ok: true, propertiesSet: true });
  const put = requests.find(request => request.method === "PUT");
  assert.equal(put.url, `${BASE_URL}${UUID}.json`);
  assert.equal(put.headers["Content-Type"], "application/json");
  assert.equal(put.body, JSON.stringify(session));

  const proppatch = requests.find(request => request.method === "PROPPATCH");
  assert.equal(proppatch.url, `${BASE_URL}${UUID}.json`);
  assert.equal(proppatch.headers["Content-Type"], "application/xml");
  assert.match(proppatch.body, /<tsm:id>123e4567-e89b-12d3-a456-426614174000<\/tsm:id>/);
  assert.match(proppatch.body, /A &lt;script&gt; &amp; &apos;quote&apos;/);
  assert.match(proppatch.body, /&lt;&amp;&gt;/);
  assert.doesNotMatch(proppatch.body, /<script>/);
});

test("uploadSession continues when PROPPATCH fails", async () => {
  const { client, requests } = makeClient({
    records: [],
    handler: request =>
      request.method === "PUT"
        ? makeResponse({ status: 201, body: "" })
        : makeResponse({ status: 500, body: "no dead properties" })
  });

  const result = await client.uploadSession(makeSession());

  assert.deepEqual(result, { ok: true, propertiesSet: false });
  assert.equal(requests.filter(request => request.method === "PROPPATCH").length, 1);
});

test("uploadSession rejects unsafe filenames before any request", async () => {
  const { client, requests } = makeClient({ records: [] });
  await assert.rejects(
    () => client.uploadSession(makeSession(), "../../etc/passwd"),
    error => error instanceof WebDAVClientError && error.reason === "invalid_filename"
  );
  assert.equal(requests.length, 0);
});

test("downloadFile validates JSON and caps the response size", async () => {
  const session = makeSession();
  const good = makeClient({
    records: [],
    handler: () => makeResponse({ status: 200, body: session })
  });
  assert.deepEqual(await good.client.downloadFile(`${UUID}.json`), session);

  const unrelated = makeClient({
    records: [],
    handler: () => makeResponse({ status: 200, body: { unrelated: true } })
  });
  await assert.rejects(
    () => unrelated.client.downloadFile(`${UUID}.json`),
    error => error instanceof WebDAVClientError && error.reason === "invalid_payload"
  );

  const oversized = makeClient({
    records: [],
    handler: () =>
      makeResponse({
        status: 200,
        body: "x",
        headers: { "content-length": String(MAX_RESPONSE_BYTES + 1) }
      })
  });
  await assert.rejects(
    () => oversized.client.downloadFile(`${UUID}.json`),
    error => error instanceof WebDAVClientError && error.reason === "response_too_large"
  );
});

test("downloadFile rejects traversal and unrelated JSON without importing it", async () => {
  const { client, requests } = makeClient({
    records: [],
    handler: () => makeResponse({ status: 200, body: { unrelated: true } })
  });

  await assert.rejects(
    () => client.downloadFile("../../etc/passwd"),
    error => error instanceof WebDAVClientError && error.reason === "invalid_filename"
  );
  assert.equal(requests.length, 0);

  await assert.rejects(
    () => client.downloadFile(`${UUID}.json`),
    error => error instanceof WebDAVClientError && error.reason === "invalid_payload"
  );
});

test("deleteFile treats 404 as success and throws on other non-2xx", async () => {
  const missing = makeClient({
    records: [],
    handler: () => makeResponse({ status: 404, body: "" })
  });
  assert.deepEqual(await missing.client.deleteFile(`${UUID}.json`), {
    ok: true,
    alreadyDeleted: true
  });

  const failed = makeClient({
    records: [],
    handler: () => makeResponse({ status: 500, body: "boom" })
  });
  await assert.rejects(
    () => failed.client.deleteFile(`${UUID}.json`),
    error => error instanceof WebDAVClientError && error.reason === "server_error"
  );
});

test("testConnection performs a PROPFIND and reports status", async () => {
  const ok = makeClient({
    records: [],
    handler: () => makeResponse({ status: 207, body: "<d:multistatus/>" })
  });
  assert.equal(await ok.client.testConnection(), true);
  assert.equal(ok.requests[0].method, "PROPFIND");

  const bad = makeClient({
    records: [],
    handler: () => makeResponse({ status: 500, body: "" })
  });
  assert.equal(await bad.client.testConnection(), false);
});
