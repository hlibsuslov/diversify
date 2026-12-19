import { defineConfig, devices } from "@playwright/test";
import type { ClockOptions } from "./e2e/support/fixtures.ts";

const CI = Boolean(process.env.CI);
// Vite picks a free port and prints it; webServer.wait below stores it here for the test workers.
const MOCK_URL = process.env.E2E_MOCK_PORT ? `http://127.0.0.1:${process.env.E2E_MOCK_PORT}` : undefined;
// The dev mock's page clock starts here (e2e/support/fixtures.ts): a Thursday at noon UTC, far from a day's edges.
// E2E_PAGE_TIME moves it, to check that the suite holds at any time.
const MOCK_TIME = process.env.E2E_PAGE_TIME ?? "2026-12-17T12:00:00Z";

/**
 * End-to-end tests (`pnpm test:e2e`). Projects:
 *  - mock: the panel on the dev mock (`pnpm dev:mock`), every scenario in e2e/mock;
 *  - mobile: the smoke scenario of e2e/mock on a phone viewport;
 *  - real: the built panel served by a real server on the simulator chain (e2e/real). Global setup builds the panel
 *    for it once; every worker of the project starts a server of its own on that build.
 */
export default defineConfig<ClockOptions>({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  // The dev mock answers every call after 140-360 ms on purpose, and a page makes several; on a busy CI runner the
  // default 5 s for an assertion to come true is close.
  expect: { timeout: 10_000 },
  use: {
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    locale: "en-US",
    timezoneId: "UTC",
  },
  globalSetup: "./e2e/real/global-setup.ts",
  globalTeardown: "./e2e/real/global-teardown.ts",
  projects: [
    { name: "mock", testDir: "./e2e/mock", testIgnore: /mobile\.spec\.ts$/, use: { ...devices["Desktop Chrome"], baseURL: MOCK_URL, pageTime: MOCK_TIME } },
    { name: "mobile", testDir: "./e2e/mock", testMatch: /mobile\.spec\.ts$/, use: { ...devices["Pixel 7"], baseURL: MOCK_URL, pageTime: MOCK_TIME } },
    // Each worker starts its own server (e2e/real/fixtures.ts), which also sets baseURL.
    { name: "real", testDir: "./e2e/real", use: { ...devices["Desktop Chrome"] } },
  ],
  webServer: {
    name: "mock",
    command: "pnpm dev:mock --host 127.0.0.1 --port 0 --strictPort",
    wait: { stdout: /Local:\s+http:\/\/127\.0\.0\.1:(?<e2e_mock_port>\d+)/ },
    timeout: 60_000,
  },
});
