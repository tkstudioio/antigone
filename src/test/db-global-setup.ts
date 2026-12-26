// Boots a throwaway embedded Postgres for the vitest `db` project, applies the migrations and
// exports DATABASE_URL for the test workers. Everything is removed in teardown.
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";

// TEST_DB_PORT lets a second checkout (a worktree) run its db tests while another run holds 5434.
const PORT = Number(process.env.TEST_DB_PORT) || 5434;
const DATABASE = "antigone_pay_test";

let pg: EmbeddedPostgres | undefined;
let dir: string | undefined;

export async function setup() {
  dir = mkdtempSync(join(tmpdir(), "antigone-pay-pg-"));
  pg = new EmbeddedPostgres({
    databaseDir: dir,
    port: PORT,
    user: "postgres",
    password: "postgres",
    persistent: false,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    onLog: () => {},
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase(DATABASE);

  const url = `postgresql://postgres:postgres@localhost:${PORT}/${DATABASE}`;
  process.env.DATABASE_URL = url;
  process.env.DATABASE_URL_UNPOOLED = url;
  // Every write encrypts the sealed columns.
  process.env.AT_REST_KEY ??= Buffer.alloc(32, 7).toString("base64");
  execSync("pnpm exec prisma migrate deploy", { stdio: "inherit", env: process.env });
}

export async function teardown() {
  await pg?.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
}
