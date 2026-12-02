import { test } from "node:test";
import assert from "node:assert/strict";

import { isValidTSMSession } from "../../src/common/sessionValidation.js";

const validSession = () => ({
  id: "3f4c0b0e-1f0e-4f4e-9c7a-2f7f4c1d9a11",
  name: "My session",
  date: 1_700_000_000_000,
  lastEditedTime: 1_700_000_100_000,
  tag: ["regular"],
  windows: { 1: { 10: { url: "https://example.com" } } },
  windowsNumber: 1,
  tabsNumber: 1,
  sessionStartTime: 1_700_000_000_000
});

test("isValidTSMSession accepts a realistic TSM session", () => {
  assert.equal(isValidTSMSession(validSession()), true);
});

test("isValidTSMSession accepts a session with no tags", () => {
  assert.equal(isValidTSMSession({ ...validSession(), tag: [] }), true);
});

test("isValidTSMSession rejects non-object values", () => {
  for (const value of [null, undefined, 0, 1, "session", true, [], [validSession()]]) {
    assert.equal(isValidTSMSession(value), false, `expected false for ${String(value)}`);
  }
});

test("isValidTSMSession requires a non-empty string id", () => {
  assert.equal(isValidTSMSession({ ...validSession(), id: undefined }), false);
  assert.equal(isValidTSMSession({ ...validSession(), id: "" }), false);
  assert.equal(isValidTSMSession({ ...validSession(), id: "   " }), false);
  assert.equal(isValidTSMSession({ ...validSession(), id: 42 }), false);
});

test("isValidTSMSession requires a string name", () => {
  assert.equal(isValidTSMSession({ ...validSession(), name: undefined }), false);
  assert.equal(isValidTSMSession({ ...validSession(), name: 123 }), false);
});

test("isValidTSMSession requires numeric date and lastEditedTime", () => {
  assert.equal(isValidTSMSession({ ...validSession(), date: "1700000000000" }), false);
  assert.equal(isValidTSMSession({ ...validSession(), date: NaN }), false);
  assert.equal(isValidTSMSession({ ...validSession(), lastEditedTime: undefined }), false);
  assert.equal(isValidTSMSession({ ...validSession(), lastEditedTime: "later" }), false);
});

test("isValidTSMSession requires an array of string tags", () => {
  assert.equal(isValidTSMSession({ ...validSession(), tag: "regular" }), false);
  assert.equal(isValidTSMSession({ ...validSession(), tag: [1, 2] }), false);
  assert.equal(isValidTSMSession({ ...validSession(), tag: undefined }), false);
});

test("isValidTSMSession requires a plain windows object and numeric tabsNumber", () => {
  assert.equal(isValidTSMSession({ ...validSession(), windows: null }), false);
  assert.equal(isValidTSMSession({ ...validSession(), windows: [] }), false);
  assert.equal(isValidTSMSession({ ...validSession(), windows: "windows" }), false);
  assert.equal(isValidTSMSession({ ...validSession(), tabsNumber: undefined }), false);
  assert.equal(isValidTSMSession({ ...validSession(), tabsNumber: "2" }), false);
});

test("isValidTSMSession ignores unrelated extra keys", () => {
  assert.equal(isValidTSMSession({ ...validSession(), extra: { anything: true } }), true);
});
