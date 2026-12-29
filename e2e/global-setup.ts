// Starts the app the browser tests run against, with its own database and environment, and returns
// what stops it (docs/testing.md). Not Playwright's `webServer`: on Windows that kills its command
// outright, which would leave the database directory and Next's edit of tsconfig.json behind.
import { randomBytes } from "node:crypto";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appEnv, migrate, startNextDev, startPostgres } from "../scripts/lib/app-stack";
import { newAdminKey } from "./admin-session";
import { saveFeeSettings } from "./fee-settings";
import { startOperator } from "./operator";
import {
  APP_PORT,
  APP_URL,
  DB_PORT,
  DIST_DIR,
  LOG_NAME,
  OPERATOR_PORT,
  OPERATOR_URL,
  PROFILE,
  type Profile,
} from "./ports";

const DAY_SEC = 86_400;

/** What each profile's app has on top of the default one's. */
const PROFILE_ENV: Record<Profile, Record<string, string>> = {
  default: {},
  // Windows short enough for a test to wait out, and a renewal open from the start (a batch lasts 7 days).
  windows: {
    NEXT_PUBLIC_ALLOW_TEST_TIMING: "true",
    DISPUTE_WINDOW_DAYS: String(180 / DAY_SEC),
    ARBITRATION_DAYS: String(120 / DAY_SEC),
    RENEW_WINDOW_HOURS: "167.98",
  },
  lightning: { NEXT_PUBLIC_LIGHTNING_ENABLED: "true" },
};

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
  // It becomes `NEXT_DIST_DIR`: a directory of the checkout, and Next may delete what is in it. Git and the
  // linters ignore the names that start like this.
  if (!/^\.next-playwright[\w.-]*$/.test(DIST_DIR)) {
    throw new Error(
      `E2E_DIST_DIR is "${DIST_DIR}": a name starting with .next-playwright, no path`
    );
  }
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
    const cronSecret = randomBytes(24).toString("hex");
    const env = appEnv({
      DATABASE_URL: postgres.url,
      APP_URL,
      NEXTAUTH_URL: APP_URL,
      NEXTAUTH_SECRET: randomBytes(32).toString("hex"),
      CRON_SECRET: cronSecret,
      AT_REST_KEY: randomBytes(32).toString("base64"),
      ADMIN_PUBKEY: admin.pubkey,
      NEXT_PUBLIC_ARK_OPERATOR_URL: OPERATOR_URL,
      NEXT_DIST_DIR: DIST_DIR,
      NEXT_TELEMETRY_DISABLED: "1",
      NEXT_PUBLIC_FIAT_PRICING_ENABLED: "true",
      // The price oracle is a third party: nothing listens here, so no test reads it.
      DIA_RPC_URL: "http://127.0.0.1:9",
      ...PROFILE_ENV[PROFILE],
    });
    migrate(env);
    const logFile = join(tmpdir(), LOG_NAME);
    app = await startNextDev({ port: APP_PORT, env, logFile });
    await saveFeeSettings(admin);
    // For the tests: the workers inherit this process's environment, the app does not (`appEnv`).
    process.env.E2E_ADMIN_WORDS = admin.words;
    process.env.E2E_ADMIN_PASSPHRASE = admin.passphrase;
    process.env.E2E_CRON_SECRET = cronSecret;
    process.env.E2E_DATABASE_URL = postgres.url;
    return stop;
  } catch (error) {
    await stop();
    throw error;
  }
}
