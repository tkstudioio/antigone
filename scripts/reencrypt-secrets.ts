/**
 * Re-encrypts the stored webhook secrets with the current `AT_REST_KEY` and format: after a key
 * rotation, and once to leave the legacy v1 format (docs/data.md#rotating-at_rest_key). Dry run by
 * default:
 *
 *   pnpm secrets:reencrypt            # show what would change
 *   pnpm secrets:reencrypt --apply    # write
 *
 * Reads `DATABASE_URL`, `AT_REST_KEY` and `AT_REST_KEY_PREVIOUS` from the environment. Refuses a
 * database that is not on localhost unless `--allow-remote-db` is passed. Prints merchants' public
 * keys and counts, never a secret. Exits 1 while a secret still needs attention.
 */
import { db } from "@/db";
import { assertLocalDatabase } from "@/db/local-database";
import { reencryptWebhookSecrets } from "@/lib/crypto/reencrypt";

const apply = process.argv.includes("--apply");

async function main() {
  assertLocalDatabase(process.env.DATABASE_URL);
  const report = await reencryptWebhookSecrets(db, { apply });
  console.log(
    `${report.total} webhook secret(s): ${report.current} current, ` +
      `${report.reencrypted} ${apply ? "re-encrypted" : "to re-encrypt (dry run)"}, ` +
      `${report.changed} changed meanwhile, ${report.unreadable.length} unreadable, ` +
      `${report.duplicated.length} duplicated`
  );
  for (const pubkey of report.unreadable) {
    console.log(
      `  unreadable: ${pubkey} (add its key to AT_REST_KEY_PREVIOUS, or rotate the secret)`
    );
  }
  for (const pubkey of report.duplicated) {
    console.log(`  duplicated: ${pubkey} (another merchant has the same secret: rotate it)`);
  }
  if (report.changed + report.unreadable.length + report.duplicated.length > 0)
    process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
