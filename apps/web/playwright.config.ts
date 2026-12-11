import { defineConfig, devices } from "@playwright/test";

const CI = Boolean(process.env.CI);
// Vite picks a free port and prints it; webServer.wait below stores it here for the test workers.
const MOCK_URL = process.env.E2E_MOCK_PORT ? `http://127.0.0.1:${process.env.E2E_MOCK_PORT}` : undefined;

/**
 * End-to-end tests (`pnpm test:e2e`). Projects:
 *  - mock: the panel on the dev mock (`pnpm dev:mock`), every scenario in e2e/mock;
 *  - mobile: the smoke scenario of e2e/mock on a phone viewport.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    locale: "en-US",
    timezoneId: "UTC",
  },
  projects: [
    { name: "mock", testDir: "./e2e/mock", testIgnore: /mobile\.spec\.ts$/, use: { ...devices["Desktop Chrome"], baseURL: MOCK_URL } },
    { name: "mobile", testDir: "./e2e/mock", testMatch: /mobile\.spec\.ts$/, use: { ...devices["Pixel 7"], baseURL: MOCK_URL } },
  ],
  webServer: {
    name: "mock",
    command: "pnpm dev:mock --host 127.0.0.1 --port 0 --strictPort",
    wait: { stdout: /Local:\s+http:\/\/127\.0\.0\.1:(?<e2e_mock_port>\d+)/ },
    timeout: 60_000,
  },
});
