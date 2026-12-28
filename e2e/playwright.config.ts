import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests of the existing critical flows, against a fresh database with
 * fictional seed data and every outside service replaced by its development
 * stand-in. Run from the repository root:
 *
 *   pnpm e2e
 *
 * The API, dashboard and portal start automatically on ports 4000, 3000 and 3001.
 * Set E2E_REUSE=1 to use servers you already started (their database must be
 * fresh seed data, and MAIL_LOG must point at the API's log).
 */
const reuse = process.env.E2E_REUSE === "1";

export default defineConfig({
  testDir: "./tests",
  outputDir: "./.out/results",
  // One shared database: flows run one after another.
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: {
    trace: "off",
    // Clients are in Houston; dates in the browser show in its time zone.
    timezoneId: "America/Chicago",
    locale: "en-US",
    actionTimeout: 15_000,
    navigationTimeout: 60_000,
  },
  projects: [
    { name: "sign-in", testMatch: /sign-in\.setup\.ts/ },
    {
      name: "desktop",
      dependencies: ["sign-in"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } },
    },
    {
      name: "phone",
      dependencies: ["desktop"],
      // Only flows with their own public screens are repeated at phone width.
      grep: /@phone/,
      use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 }, hasTouch: true },
    },
  ],
  webServer: reuse
    ? undefined
    : [
        {
          command: "node e2e/start-api.mjs",
          cwd: "..",
          url: "http://localhost:4000/api/health/ready",
          timeout: 240_000,
          reuseExistingServer: false,
          stdout: "pipe",
        },
        {
          command: "pnpm --filter @pb/dashboard dev",
          cwd: "..",
          url: "http://localhost:3000/sign-in",
          timeout: 240_000,
          reuseExistingServer: false,
        },
        {
          command: "pnpm --filter @pb/portal dev",
          cwd: "..",
          url: "http://localhost:3001/magnolia-notary",
          timeout: 240_000,
          reuseExistingServer: false,
        },
      ],
});
