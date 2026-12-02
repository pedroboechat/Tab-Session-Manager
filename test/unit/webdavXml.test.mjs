import { test } from "node:test";
import assert from "node:assert/strict";

import {
  assertSafeXMLText,
  mapPropfindRecords,
  parsePropfindDocument,
  DAV_NAMESPACE,
  CUSTOM_NAMESPACE
} from "../../src/common/webdavXml.js";

const OK = "HTTP/1.1 200 OK";
const NOT_FOUND = "HTTP/1.1 404 Not Found";

const prop = (namespaceURI, localName, value, status = OK) => ({
  namespaceURI,
  localName,
  value,
  status
});
const dav = (localName, value, status) => prop(DAV_NAMESPACE, localName, value, status);
const tsm = (localName, value, status) => prop(CUSTOM_NAMESPACE, localName, value, status);
const response = (href, props) => ({ href, props });

test("assertSafeXMLText accepts ordinary multistatus XML", () => {
  assert.equal(assertSafeXMLText('<d:multistatus xmlns:d="DAV:"></d:multistatus>'), true);
});

test("assertSafeXMLText rejects DOCTYPE and ENTITY declarations", () => {
  assert.throws(() => assertSafeXMLText('<!DOCTYPE x [<!ENTITY y "z">]><x/>'), /DOCTYPE|ENTITY/);
  assert.throws(() => assertSafeXMLText('<x><!ENTITY y "z"></x>'), /DOCTYPE|ENTITY/);
  assert.throws(() => assertSafeXMLText("<!doctype x><x/>"), /DOCTYPE|ENTITY/);
});

test("assertSafeXMLText rejects non-string input", () => {
  assert.throws(() => assertSafeXMLText(undefined), /not a string/);
  assert.throws(() => assertSafeXMLText(null), /not a string/);
});

test("mapPropfindRecords filters non-2xx propstat entries", () => {
  const files = mapPropfindRecords([
    response("/dav/sessions/session-a.json", [
      dav("getlastmodified", "Wed, 01 Jan 2025 00:00:00 GMT"),
      dav("getcontentlength", "100"),
      tsm("id", "session-a")
    ]),
    response("/dav/sessions/session-b.json", [
      tsm("id", "ignored-id", NOT_FOUND),
      dav("displayname", "ignored-name", NOT_FOUND),
      dav("getlastmodified", "Thu, 02 Jan 2025 00:00:00 GMT")
    ])
  ]);

  assert.equal(files.length, 2);
  assert.equal(files[1].name, "session-b");
  assert.equal(files[1].displayName, "session-b.json");
  assert.equal(files[1].appProperties.lastEditedTime, Date.parse("Thu, 02 Jan 2025 00:00:00 GMT"));
});

test("mapPropfindRecords preserves server order", () => {
  const files = mapPropfindRecords([
    response("/dav/sessions/first.json", [tsm("id", "first")]),
    response("/dav/sessions/second.json", [tsm("id", "second")]),
    response("/dav/sessions/third.json", [tsm("id", "third")])
  ]);

  assert.deepEqual(
    files.map(file => file.name),
    ["first", "second", "third"]
  );
});

test("mapPropfindRecords resolves props by namespace URI and local name", () => {
  const [file] = mapPropfindRecords([
    response("/dav/sessions/by-ns.json", [
      prop("urn:not-tsm", "id", "evil-id"),
      prop("urn:not-tsm", "tag", "evil-tag"),
      prop(DAV_NAMESPACE, "id", "dav-id"),
      tsm("id", "real-id"),
      tsm("tag", "userSaved,work"),
      tsm("tabsNumber", "7"),
      tsm("windowsNumber", "2")
    ])
  ]);

  assert.equal(file.name, "real-id");
  assert.equal(file.appProperties.id, "real-id");
  assert.deepEqual(file.appProperties.tag, ["userSaved", "work"]);
  assert.equal(file.appProperties.tabsNumber, 7);
  assert.equal(file.appProperties.windowsNumber, 2);
});

test("mapPropfindRecords normalizes encoded, query, and backslash hrefs", () => {
  const files = mapPropfindRecords([
    response("https://dav.example.com/dav/sessions/session%20one.json?download=1", [
      tsm("id", "session one")
    ]),
    response("\\dav\\sessions\\win.json", [tsm("id", "win")])
  ]);

  assert.equal(files[0].href, "https://dav.example.com/dav/sessions/session one.json?download=1");
  assert.equal(files[0].fileName, "session one.json");
  assert.equal(files[0].id, "session one.json");
  assert.equal(files[0].name, "session one");
  assert.equal(files[1].href, "/dav/sessions/win.json");
  assert.equal(files[1].fileName, "win.json");
});

test("mapPropfindRecords skips collections and parent directories", () => {
  const files = mapPropfindRecords([
    response("/dav/sessions/", [dav("resourcetype", "collection")]),
    response("/dav/sessions/nested/", []),
    response("/dav/sessions/actual.json", [tsm("id", "actual")])
  ]);

  assert.deepEqual(
    files.map(file => file.name),
    ["actual"]
  );
});

test("mapPropfindRecords falls back to the filename when tsm:id is absent", () => {
  const [file] = mapPropfindRecords([
    response("/dav/sessions/123e4567-e89b-12d3-a456-426614174000.json", [
      dav("getcontentlength", "42")
    ])
  ]);

  assert.equal(file.name, "123e4567-e89b-12d3-a456-426614174000");
  assert.equal(file.id, "123e4567-e89b-12d3-a456-426614174000.json");
  assert.equal(file.size, 42);
});

test("mapPropfindRecords accepts a flat list of prop records", () => {
  const [file] = mapPropfindRecords([
    {
      href: "/dav/sessions/flat.json",
      namespaceURI: DAV_NAMESPACE,
      localName: "getlastmodified",
      value: "Wed, 01 Jan 2025 00:00:00 GMT",
      status: OK
    },
    {
      href: "/dav/sessions/flat.json",
      namespaceURI: CUSTOM_NAMESPACE,
      localName: "id",
      value: "flat-id",
      status: OK
    },
    {
      href: "/dav/sessions/flat.json",
      namespaceURI: CUSTOM_NAMESPACE,
      localName: "tag",
      value: "ignored",
      status: NOT_FOUND
    }
  ]);

  assert.equal(file.name, "flat-id");
  assert.deepEqual(file.appProperties.tag, []);
  assert.equal(file.appProperties.lastEditedTime, Date.parse("Wed, 01 Jan 2025 00:00:00 GMT"));
});

test("mapPropfindRecords ignores malformed input", () => {
  assert.deepEqual(mapPropfindRecords(undefined), []);
  assert.deepEqual(mapPropfindRecords([null, {}, "nope"]), []);
});

const element = (localName, namespaceURI, textContent = "", children = []) => ({
  localName,
  namespaceURI,
  textContent,
  children
});

const fakeDocument = root => {
  const collectIn = (scope, namespaceURI, localName) => {
    const matches = [];
    const visit = node => {
      const namespaceMatches = namespaceURI === "*" || node.namespaceURI === namespaceURI;
      if (namespaceMatches && node.localName === localName) matches.push(node);
      for (const child of node.children || []) visit(child);
    };
    visit(scope);
    return matches;
  };

  const attachTraversal = node => {
    node.getElementsByTagNameNS = (namespaceURI, localName) =>
      collectIn(node, namespaceURI, localName);
    node.getElementsByTagName = localName => collectIn(node, "*", localName);
    for (const child of node.children || []) attachTraversal(child);
  };

  attachTraversal(root);

  return {
    documentElement: root,
    getElementsByTagNameNS: (namespaceURI, localName) => collectIn(root, namespaceURI, localName),
    getElementsByTagName: localName => collectIn(root, "*", localName)
  };
};

const davElement = (localName, textContent = "", children = []) =>
  element(localName, DAV_NAMESPACE, textContent, children);
const tsmElement = (localName, textContent = "", children = []) =>
  element(localName, CUSTOM_NAMESPACE, textContent, children);

const makePropstat = (status, propChildren) =>
  davElement("propstat", "", [davElement("prop", "", propChildren), davElement("status", status)]);

test("parsePropfindDocument walks a DOM and maps responses", () => {
  const root = davElement("multistatus", "", [
    davElement("response", "", [
      davElement("href", "/dav/sessions/a.json"),
      makePropstat(OK, [
        davElement("getlastmodified", "Wed, 01 Jan 2025 00:00:00 GMT"),
        tsmElement("id", "session-a")
      ])
    ]),
    davElement("response", "", [
      davElement("href", "/dav/sessions/"),
      makePropstat(OK, [davElement("resourcetype", "", [davElement("collection")])])
    ]),
    davElement("response", "", [
      davElement("href", "/dav/sessions/b.json"),
      makePropstat(NOT_FOUND, [tsmElement("id", "stale-id")]),
      makePropstat(OK, [davElement("getcontentlength", "12")])
    ])
  ]);

  const files = parsePropfindDocument(fakeDocument(root));

  assert.deepEqual(
    files.map(file => file.name),
    ["session-a", "b"]
  );
  assert.equal(files[1].size, 12);
});

test("parsePropfindDocument rejects parsererror documents", () => {
  const parserError = element(
    "parsererror",
    "http://www.mozilla.org/newlayout/xml/parsererror.xml"
  );
  assert.throws(() => parsePropfindDocument(fakeDocument(parserError)), /parsing error/);
});
