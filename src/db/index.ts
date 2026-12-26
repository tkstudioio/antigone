import "dotenv/config";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import type { PoolConfig } from "pg";
import { poolSettings } from "./pool-config";
import { withSealedColumns } from "./sealed-columns";

const url = process.env.DATABASE_URL;
if (!url) {
  throw new Error(
    "DATABASE_URL is required. Set it in .env.local pointing to your PostgreSQL instance."
  );
}

// Optional TLS: point DATABASE_CA_CERT at a PEM CA file to verify the server certificate.
// Defaults to verify-full; set DATABASE_SSL_NO_VERIFY=true to skip hostname/chain checks
// (verify-ca — useful when the cert's CN/SAN doesn't include the host IP).
function resolveSsl(): PoolConfig["ssl"] {
  const caPath = process.env.DATABASE_CA_CERT;
  if (!caPath) return undefined;
  return {
    ca: readFileSync(caPath, "utf8"),
    rejectUnauthorized: process.env.DATABASE_SSL_NO_VERIFY !== "true",
  };
}

const ssl = resolveSsl();
const adapter = new PrismaPg({
  connectionString: url,
  ...(ssl ? { ssl } : {}),
  ...poolSettings(process.env),
});

const globalForDb = globalThis as unknown as {
  prismaClient?: PrismaClient;
};

/**
 * The client WITHOUT the column encryption: it reads ciphertext and would store plaintext. Only for
 * `pnpm secrets:reencrypt` and tests that look at the stored bytes (ESLint refuses it elsewhere).
 */
const rawDb =
  globalForDb.prismaClient ??
  new PrismaClient({
    adapter,
    // An error never prints the arguments of the query that failed.
    errorFormat: "minimal",
  });

if (process.env.NODE_ENV !== "production") globalForDb.prismaClient = rawDb;

/** The app's database client: it encrypts and decrypts the columns of `sealed-columns.ts`. */
const db = withSealedColumns(rawDb);

/**
 * The same for reads that show things: a value that does not open reads as `UNREADABLE` instead of failing
 * the whole read, so one bad row does not take a list down. Whoever uses it checks what it acts on (a
 * payment's seal, a signature): the placeholder matches neither.
 */
const lenientDb = withSealedColumns(rawDb, { lenient: true });

export { db, lenientDb, rawDb };
