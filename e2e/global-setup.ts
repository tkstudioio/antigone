// Starts the app the browser tests run against, with its own database and environment, and returns
// what stops it (docs/testing.md). Not Playwright's `webServer`: on Windows that kills its command
// outright, which would leave the database directory and Next's edit of tsconfig.json behind.
import { randomBytes } from "node:crypto";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appEnv, migrate, startNextDev, startPostgres } from "../scripts/lib/app-stack";
import { newAdminKey, saveFeeSettings } from "./fee-settings";
import { startOperator } from "./operator";
import { APP_PORT, APP_URL, DB_PORT, OPERATOR_PORT, OPERATOR_URL } from "./ports";

function assertPortFree(port: number, variable: string) {
  return new Promise<void>((resolve, reject) => {
    const socket = connect(port, "localhost");
    socket.once("connect", () => {
      socket.destroy();
      reject(new Error(`Port ${port} is in use: stop what listens on it, or set ${variable}`));
    });
    socket.once("error", () => resolve());
  });
}

export default async function globalSetup() {
  await assertPortFree(APP_PORT, "E2E_APP_PORT");
  await assertPortFree(DB_PORT, "E2E_DB_PORT");
  await assertPortFree(OPERATOR_PORT, "E2E_OPERATOR_PORT");

  const admin = newAdminKey();
  const postgres = await startPostgres({ port: DB_PORT, database: "antigone_pay_playwright" });
  let operator: Awaited<ReturnType<typeof startOperator>> | undefined;
  let app: Awaited<ReturnType<typeof startNextDev>> | undefined;
  const stop = async () => {
    await Promise.all([app?.stop(), operator?.stop(), postgres.stop()]);
  };
  try {
    operator = await startOperator();
    const env = appEnv({
      DATABASE_URL: postgres.url,
      APP_URL,
      NEXTAUTH_URL: APP_URL,
      NEXTAUTH_SECRET: randomBytes(32).toString("hex"),
      CRON_SECRET: randomBytes(24).toString("hex"),
      AT_REST_KEY: randomBytes(32).toString("base64"),
      ADMIN_PUBKEY: admin.pubkey,
      NEXT_PUBLIC_ARK_OPERATOR_URL: OPERATOR_URL,
      NEXT_DIST_DIR: ".next-playwright",
      NEXT_TELEMETRY_DISABLED: "1",
    });
    migrate(env);
    const logFile = join(tmpdir(), "antigone-pay-playwright-next.log");
    app = await startNextDev({ port: APP_PORT, env, logFile });
    await saveFeeSettings(admin);
    return stop;
  } catch (error) {
    await stop();
    throw error;
  }
}
