import { test } from "node:test";
import assert from "node:assert/strict";

import {
  createWebDAVClient,
  WebDAVClientError,
  PROPFIND_BODY,
  MAX_RESPONSE_BYTES
} from "../../src/common/webdavClient.js";
import { mapPropfindRecords, DAV_NAMESPACE, CUSTOM_NAMESPACE } from "../../src/common/webdavXml.js";
import { encodeBasicAuth } from "../../src/common/webdavAuthHeader.js";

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

test("listFiles accepts 207 and 200 responses", async () => {
  for (const status of [207, 200]) {
    const { client } = makeClient({
      records: [customRecord()],
      handler: () => makeResponse({ status, body: "<d:multistatus/>" })
    });
    const result = await client.listFiles();
    assert.equal(result.ok, true, `status ${status}`);
    assert.equal(result.complete, true, `status ${status}`);
  }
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
