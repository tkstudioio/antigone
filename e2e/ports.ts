import { randomBytes } from "node:crypto";

const PROFILES = ["default", "windows", "lightning"] as const;
export type Profile = (typeof PROFILES)[number];

/** Which app the run starts, and which tests it runs against it (docs/testing.md#profiles). */
function profile(): Profile {
  const name = process.env.E2E_PROFILE || "default";
  const known = PROFILES.find((value) => value === name);
  if (!known) throw new Error(`E2E_PROFILE is "${name}": one of ${PROFILES.join(", ")}`);
  return known;
}

export const PROFILE: Profile = profile();
/** At the end of what each profile has of its own: the build, the log, the results, the report. */
export const SUFFIX = PROFILE === "default" ? "" : `-${PROFILE}`;
/** The build directory of the run's `next dev`: one per profile, as their bundles differ. */
export const DIST_DIR = process.env.E2E_DIST_DIR || `.next-playwright${SUFFIX}`;

/** What the setup drew for this run and left in the environment of the tests (never print it). */
export function runValue(name: string) {
  const value = process.env[name];
  if (value) return value;
  throw new Error(`${name} is not set: close Playwright (the --ui window too) and start it again`);
}

// Away from every other script's ports (docs/testing.md); a second checkout can move them.
export const APP_PORT = Number(process.env.E2E_APP_PORT) || 3300;
export const DB_PORT = Number(process.env.E2E_DB_PORT) || 5440;
/** With the port, since the temporary directory is shared by every checkout. */
export const LOG_NAME = `antigone-pay-playwright-next${SUFFIX}-${APP_PORT}.log`;
/** The one address the app is opened at: signatures and links are bound to it. */
export const APP_URL = `http://localhost:${APP_PORT}`;
/** The stand-in for the Arkade operator (`operator.ts`). */
export const OPERATOR_PORT = Number(process.env.E2E_OPERATOR_PORT) || 3301;
export const OPERATOR_URL = `http://localhost:${OPERATOR_PORT}`;
/** The stand-in for the price oracle (`oracle.ts`). */
export const ORACLE_PORT = Number(process.env.E2E_ORACLE_PORT) || 3302;
export const ORACLE_URL = `http://localhost:${ORACLE_PORT}`;

/** A client address of its own (`x-real-ip`), for the rate limits counted per address. */
export const newClientAddress = () => `10.${[...randomBytes(3)].join(".")}`;
