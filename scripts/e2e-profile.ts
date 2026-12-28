// `pnpm test:e2e:windows` and `:lightning`: Playwright with `E2E_PROFILE` set, on every system, with the
// arguments passed on (docs/testing.md#profiles).
import { spawn } from "node:child_process";

const [profile, ...args] = process.argv.slice(2);
const playwright = spawn(
  process.execPath,
  ["node_modules/@playwright/test/cli.js", "test", ...args],
  { stdio: "inherit", env: { ...process.env, E2E_PROFILE: profile } }
);
// Ctrl+C reaches Playwright too, which stops the app: wait for it.
process.on("SIGINT", () => {});
playwright.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
