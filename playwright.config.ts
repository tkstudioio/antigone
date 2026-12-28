import { defineConfig, devices } from "@playwright/test";
import { APP_URL, PROFILE, SUFFIX } from "./e2e/ports";
import { hasFaucetToken } from "./scripts/lib/faucet";

const CI = Boolean(process.env.CI);
const HTML_REPORT: ["html", object] = [
  "html",
  { open: "never", outputFolder: `playwright-report${SUFFIX}` },
];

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
  // Tests that pay go one at a time: the operator, the explorer and the solver limit an address.
  workers: CI || hasFaucetToken() ? 1 : 2,
  // One per profile, or its run would delete the traces and the report of another.
  outputDir: `test-results${SUFFIX}`,
  reporter: CI ? [["github"], ["list"], HTML_REPORT] : [["list"], HTML_REPORT],
  use: {
    baseURL: APP_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
