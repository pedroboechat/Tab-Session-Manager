import { test } from "node:test";
import assert from "node:assert/strict";

import { encodeBasicAuth } from "../../src/common/webdavAuthHeader.js";

const expectedHeader = (username, password) =>
  `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;

// ---------------------------------------------------------------------------
// ASCII
// ---------------------------------------------------------------------------

test("encodeBasicAuth builds an ASCII Basic header", () => {
  assert.equal(encodeBasicAuth("user", "pass"), "Basic dXNlcjpwYXNz");
  assert.equal(encodeBasicAuth("alice", "s3cret!"), expectedHeader("alice", "s3cret!"));
});

test("encodeBasicAuth allows colons in the password", () => {
  assert.equal(encodeBasicAuth("alice", "pa:ss:word"), expectedHeader("alice", "pa:ss:word"));
});

// ---------------------------------------------------------------------------
// RFC 7617 UTF-8
// ---------------------------------------------------------------------------

test("encodeBasicAuth encodes accented letters as UTF-8 bytes", () => {
  const header = encodeBasicAuth("usér", "pässwörd");
  assert.equal(header, expectedHeader("usér", "pässwörd"));
  assert.equal(header, "Basic dXPDqXI6cMOkc3N3w7ZyZA==");
});

test("encodeBasicAuth encodes CJK credentials as UTF-8 bytes", () => {
  const header = encodeBasicAuth("日本", "パスワード");
  assert.equal(header, expectedHeader("日本", "パスワード"));
});

test("encodeBasicAuth encodes emoji credentials as UTF-8 bytes", () => {
  const header = encodeBasicAuth("user😀", "locked🔐");
  assert.equal(header, expectedHeader("user😀", "locked🔐"));
});

test("encodeBasicAuth RFC 7617 output is not legacy btoa/Latin-1 output", () => {
  const header = encodeBasicAuth("usér", "päss");
  const latin1 = Buffer.from("usér:päss", "latin1").toString("base64");
  assert.equal(header, expectedHeader("usér", "päss"));
  assert.notEqual(header, `Basic ${latin1}`);
});

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

test("encodeBasicAuth rejects a colon in the username", () => {
  assert.throws(() => encodeBasicAuth("user:name", "pass"), /must not contain ':'/);
  assert.throws(() => encodeBasicAuth(":alice", ""), /must not contain ':'/);
});

test("encodeBasicAuth rejects control characters in either field", () => {
  const controls = ["\u0000", "\u0001", "\t", "\n", "\r", "\u001f", "\u007f"];
  for (const control of controls) {
    assert.throws(
      () => encodeBasicAuth(`user${control}`, "pass"),
      /control characters/,
      `username control ${JSON.stringify(control)}`
    );
    assert.throws(
      () => encodeBasicAuth("user", `pass${control}`),
      /control characters/,
      `password control ${JSON.stringify(control)}`
    );
  }
});

test("encodeBasicAuth rejects non-string arguments", () => {
  for (const value of [undefined, null, 0, {}, []]) {
    assert.throws(() => encodeBasicAuth(value, "pass"), TypeError);
    assert.throws(() => encodeBasicAuth("user", value), TypeError);
  }
});

test("encodeBasicAuth accepts spaces and an empty password", () => {
  assert.equal(encodeBasicAuth("alice smith", ""), expectedHeader("alice smith", ""));
  assert.equal(encodeBasicAuth("", ""), "Basic Og==");
});
