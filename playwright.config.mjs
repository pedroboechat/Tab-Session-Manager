import { defineConfig } from "@playwright/test";

/**
 * Chrome extension E2E configuration.
 *
 * The repo's unit tests use `node:test` and end in `.test.mjs`, so the default
 * Playwright matcher would try to run them. Scope discovery to `test/e2e` and
 * keep a single worker because the extension state (IndexedDB + settings) is
 * shared across the scenarios in the spec.
 */
export default defineConfig({
  testDir: "./test/e2e",
  testMatch: "**/*.spec.mjs",
  fullyParallel: false,
  workers: 1,
  timeout: 240000,
  expect: { timeout: 20000 },
  reporter: [["list"]],
  outputDir: "test-results",
  use: {
    trace: "off",
    video: "off",
    screenshot: "off"
  }
});
