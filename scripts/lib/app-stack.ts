// A throwaway app for end-to-end checks: an embedded Postgres with every migration applied and a
// `next dev` on it. Shared by `pnpm test:e2e` (e2e/global-setup.ts), `pnpm e2e:happy`,
// `pnpm e2e:dispute`.
import { execFileSync, execSync, spawn } from "node:child_process";
import {
  createWriteStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";

// `taskkill /T` alone was seen to take 13 s on a developer's Windows machine.
const STOP_TIMEOUT_MS = 60_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The only variables of this shell the app's processes inherit (a developer's shell may hold
 * secrets and a DATABASE_URL): what Windows, Node, pnpm/corepack and Prisma need to run, matched
 * case-insensitively. Everything else the app reads is set by the caller of `appEnv`.
 */
const INHERITED_ENV =
  /^(PATH|PATHEXT|HOME|USERPROFILE|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|APPDATA|LOCALAPPDATA|XDG_[A-Z_]+|PNPM_HOME|COREPACK_[A-Z_]+|NODE[A-Z_]*)$/i;

/**
 * The complete environment of a throwaway app. Next and Prisma also read the checkout's `.env`
 * files, which may point at a real database, but never over a variable that is already set: so
 * every variable `.env.example` names is set here, to an empty string (the app reads it as unset)
 * unless `vars` has it. `DATABASE_URL_UNPOOLED` matters most: the Prisma CLI prefers it.
 */
export function appEnv(vars: { DATABASE_URL: string } & Record<string, string>): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(([name]) => INHERITED_ENV.test(name));
  const known = [...readFileSync(".env.example", "utf8").matchAll(/^(?:# )?([A-Z][A-Z0-9_]+)=/gm)];
  return {
    ...Object.fromEntries(known.map(([, name]) => [name, ""])),
    ...Object.fromEntries(inherited),
    // Not inherited: a test runner sets it to "test", which is not what `next dev` runs with.
    NODE_ENV: "development",
    DATABASE_URL_UNPOOLED: vars.DATABASE_URL,
    ...vars,
  };
}

/** Kills the process tree of `pid` (a process group on POSIX), without waiting for it to exit. */
function killTreeSync(pid: number) {
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      process.kill(-pid, "SIGTERM");
    }
  } catch {
    // already gone
  }
}

/**
 * Starts an empty Postgres on `port`, its data in a temporary directory that `stop` deletes.
 * An exit without `stop` (Ctrl+C) stops it too.
 */
export async function startPostgres({ port, database }: { port: number; database: string }) {
  const dir = mkdtempSync(join(tmpdir(), `${database.replaceAll("_", "-")}-`));
  const pg = new EmbeddedPostgres({
    databaseDir: dir,
    port,
    user: "postgres",
    password: "postgres",
    // Deleted here instead: right after a kill Windows still holds the files, and `pg.stop()` does
    // not retry.
    persistent: true,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    onLog: () => {},
  });
  const removeData = () =>
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  const onExit = () => {
    const pidFile = join(dir, "postmaster.pid");
    const pid = existsSync(pidFile) ? parseInt(readFileSync(pidFile, "utf8"), 10) : NaN;
    if (pid > 0) {
      try {
        if (process.platform === "win32") killTreeSync(pid);
        else process.kill(pid, "SIGINT");
      } catch {
        // already gone
      }
    }
    removeData();
  };
  process.once("exit", onExit);
  const stop = async () => {
    // `pg.stop()` never settles when the server is already gone.
    await Promise.race([pg.stop(), sleep(STOP_TIMEOUT_MS)]);
    // Windows can hold the directory for some seconds more (EBUSY).
    for (let attempt = 1; ; attempt++) {
      try {
        removeData();
        break;
      } catch (error) {
        if (attempt === 5) throw error;
        await sleep(1_000);
      }
    }
    process.off("exit", onExit);
  };
  try {
    await pg.initialise();
    await pg.start();
    await pg.createDatabase(database);
  } catch (error) {
    await stop();
    throw error ?? new Error(`Postgres did not start on port ${port}`);
  }
  return { url: `postgresql://postgres:postgres@localhost:${port}/${database}`, stop };
}

/** Applies every migration to the database of `env` (`appEnv`). */
export function migrate(env: NodeJS.ProcessEnv) {
  try {
    execSync("pnpm exec prisma migrate deploy", { stdio: "pipe", env });
  } catch (error) {
    const { stdout, stderr } = error as { stdout?: Buffer; stderr?: Buffer };
    throw new Error(`prisma migrate deploy failed:\n${stdout ?? ""}${stderr ?? ""}`);
  }
}

/**
 * Runs `next dev` on `port` with `env` (`appEnv`; it must set its own `NEXT_DIST_DIR`, since Next
 * allows one dev server per build directory and a developer's may run on `.next`). Resolves once
 * the app answers and reaches its database. `stop` also runs, synchronously, if this process exits
 * without calling it.
 */
export async function startNextDev(options: {
  port: number;
  env: NodeJS.ProcessEnv;
  logFile: string;
}) {
  const { port, env, logFile } = options;
  // `next dev` adds its build directory's types to tsconfig.json and rewrites next-env.d.ts.
  const rewritten = ["tsconfig.json", "next-env.d.ts"]
    .filter((file) => existsSync(file))
    .map((file) => ({ file, text: readFileSync(file, "utf8") }));
  const restore = () => {
    for (const { file, text } of rewritten) writeFileSync(file, text);
  };

  const out = createWriteStream(logFile);
  const child = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "dev", "-p", String(port)],
    { env, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] }
  );
  child.stdout.pipe(out);
  child.stderr.pipe(out);
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));

  const running = () => child.exitCode === null && child.signalCode === null;
  const onExit = () => {
    if (child.pid && running()) killTreeSync(child.pid);
    restore();
  };
  process.once("exit", onExit);
  const stop = async () => {
    if (child.pid && running()) {
      if (process.platform === "win32") {
        // Not the synchronous one, so that the database can stop at the same time.
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      } else {
        killTreeSync(child.pid);
      }
      await Promise.race([exited, sleep(STOP_TIMEOUT_MS)]);
    }
    restore();
    process.off("exit", onExit);
  };

  for (let i = 0; i < 180; i++) {
    if (!running()) break;
    try {
      const response = await fetch(`http://localhost:${port}/api/public/config`);
      if (response.status < 500) return { stop };
    } catch {
      // not up yet
    }
    await sleep(1_000);
  }
  const reason = running() ? "did not answer in time" : `exited (${child.exitCode})`;
  await stop();
  throw new Error(`next dev ${reason}: see ${logFile}`);
}
