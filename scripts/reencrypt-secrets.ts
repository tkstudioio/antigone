/**
 * Re-encrypts what is encrypted at rest with the current `AT_REST_KEY`: the webhook secrets, the sealed
 * columns, the reference index and the payment seals. After a key rotation, and once to leave the legacy
 * formats (docs/data.md#rotating-at_rest_key). Dry run by default:
 *
 *   pnpm secrets:reencrypt                              # show what would change
 *   pnpm secrets:reencrypt --apply                      # write
 *   pnpm secrets:reencrypt --adopt-plaintext [--apply]  # once: also encrypt rows from before the sealed
 *                                                       # columns, vouching for what is in them now
 *
 * Reads `DATABASE_URL`, `AT_REST_KEY` and `AT_REST_KEY_PREVIOUS` from the environment. Refuses a
 * database that is not on localhost unless `--allow-remote-db` is passed. Prints public keys, ids and
 * counts, never a secret or a value. Exits 1 while something still needs attention.
 */
import { rawDb } from "@/db";
import { assertLocalDatabase } from "@/db/local-database";
import { reencryptWebhookSecrets, resealColumns } from "@/lib/crypto/reencrypt";

const apply = process.argv.includes("--apply");
const adoptPlaintext = process.argv.includes("--adopt-plaintext");
const rewritten = apply ? "re-encrypted" : "to re-encrypt (dry run)";

/** Row keys listed per problem: the counts say the rest. */
const LISTED = 20;

function list(problem: string, rows: string[], advice: string) {
  for (const row of rows.slice(0, LISTED)) console.log(`  ${problem}: ${row} (${advice})`);
  if (rows.length > LISTED) console.log(`  ${problem}: ${rows.length - LISTED} more`);
}

async function main() {
  assertLocalDatabase(process.env.DATABASE_URL);
  const secrets = await reencryptWebhookSecrets(rawDb, { apply });
  console.log(
    `${secrets.total} webhook secret(s): ${secrets.current} current, ` +
      `${secrets.reencrypted} ${rewritten}, ` +
      `${secrets.changed} changed meanwhile, ${secrets.unreadable.length} unreadable, ` +
      `${secrets.duplicated.length} duplicated`
  );
  const readWith = "add its key to AT_REST_KEY_PREVIOUS";
  list("unreadable", secrets.unreadable, `${readWith}, or rotate the secret`);
  list("duplicated", secrets.duplicated, "another merchant has the same secret: rotate it");
  let problems = secrets.changed + secrets.unreadable.length + secrets.duplicated.length;

  for (const report of await resealColumns(rawDb, { apply, adoptPlaintext })) {
    console.log(
      `${report.rows} ${report.table} row(s): ${report.current} current, ` +
        `${report.resealed} ${rewritten}, ${report.changed} changed meanwhile, ` +
        `${report.unreadable.length} unreadable, ${report.plaintext.length} plaintext, ` +
        `${report.altered.length} altered`
    );
    // All of them: adopting vouches for what these rows say.
    for (const row of report.adopted) console.log(`  adopted: ${report.table} ${row}`);
    list("unreadable", report.unreadable, `${readWith}; if no key opens it, it was changed`);
    list(
      "plaintext",
      report.plaintext,
      "never encrypted, or written by somebody else: see the docs"
    );
    list("altered", report.altered, "its merchant, amount or order was changed: do not use it");
    problems +=
      report.changed + report.unreadable.length + report.plaintext.length + report.altered.length;
  }
  if (problems > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => rawDb.$disconnect());
