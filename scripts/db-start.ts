// Local development Postgres (no Docker): persistent data in .pgdata/, port 5433.
// Runs in the foreground until Ctrl+C. Pair with DATABASE_URL from .env.example.
import { existsSync } from "node:fs";
import EmbeddedPostgres from "embedded-postgres";

const DATABASE = "antigone_pay";
const databaseDir = ".pgdata";

const pg = new EmbeddedPostgres({
  databaseDir,
  port: 5433,
  user: "postgres",
  password: "postgres",
  persistent: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
});

async function main() {
  if (!existsSync(`${databaseDir}/PG_VERSION`)) await pg.initialise();
  await pg.start();
  try {
    await pg.createDatabase(DATABASE);
  } catch {
    // Already exists.
  }
  console.log(`Postgres ready: postgresql://postgres:postgres@localhost:5433/${DATABASE}`);

  const stop = async () => {
    await pg.stop();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
