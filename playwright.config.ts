import { defineConfig, devices } from "@playwright/test";
import { APP_URL, PROFILE } from "./e2e/ports";

const CI = Boolean(process.env.CI);

// Browser tests (docs/testing.md). The app and its database are started by `globalSetup`, every run.
export default defineConfig({
  // A profile's app is not the default one's: its tests are in a directory of their own.
  testDir: PROFILE === "default" ? "./e2e" : `./e2e/${PROFILE}`,
  testIgnore: PROFILE === "default" ? ["**/e2e/windows/**", "**/e2e/lightning/**"] : [],
  globalSetup: "./e2e/global-setup.ts",
  // Paid tests run one after the other and take minutes each.
  globalTimeout: (CI ? 15 : 60) * 60_000,
  // `next dev` compiles a page the first time a test opens it.
  timeout: 90_000,
  expect: { timeout: 30_000 },
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  workers: CI ? 1 : undefined,
  reporter: CI
    ? [["github"], ["list"], ["html", { open: "never" }]]
    : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: APP_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
