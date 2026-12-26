/**
 * One-off backfill: what the buyer received from a verdict, for payments that became `resolved`
 * before the watcher recorded it (`refundedAmount` was only written for `refunded`).
 *
 * For each `resolved` payment with no `refundedAmount`, the last transaction in its `txids` (the
 * verdict: `arbitrate` or `fallback`) is read from the Arkade indexer and the outputs paying the
 * buyer's refund script are summed (`buyerAmountOf`, as the watcher does now). Dry run by default:
 *
 *   pnpm exec tsx --env-file=.env.local scripts/backfill-verdict-split.ts          # show
 *   pnpm exec tsx --env-file=.env.local scripts/backfill-verdict-split.ts --apply  # write
 *
 * Only `refundedAmount` is written, and only where it is still null (re-running is a no-op).
 * `--apply` on a database that is not on localhost also needs `--allow-remote-db`.
 */
import { RestIndexerProvider } from "@arkade-os/sdk";

import { db } from "@/db";
import { assertLocalDatabase } from "@/db/local-database";
import { OPERATOR_URL } from "@/lib/ark/operator";
import { buyerAmountOf, type WatchedContract } from "@/lib/contract/classify";
import type { PaymentParams } from "@/lib/contract/params";

const apply = process.argv.includes("--apply");

async function main() {
  if (apply) assertLocalDatabase(process.env.DATABASE_URL);
  const indexer = new RestIndexerProvider(OPERATOR_URL);
  const rows = await db.payment.findMany({
    where: { status: "resolved", refundedAmount: null },
    select: { id: true, contractParams: true, txids: true, paidAmount: true, verdict: true },
  });
  console.log(
    `${rows.length} resolved payment(s) without the buyer's leg${apply ? "" : " (dry run)"}`
  );

  let written = 0;
  for (const row of rows) {
    const txids = row.txids ? (JSON.parse(row.txids) as string[]) : [];
    const verdictTxid = txids.at(-1);
    if (!row.contractParams || !verdictTxid) {
      console.log(`  ${row.id}: skipped (no contract or no transaction recorded)`);
      continue;
    }
    // `buyerAmountOf` reads only the params' buyer refund script.
    const contract = { params: JSON.parse(row.contractParams) as PaymentParams } as WatchedContract;
    const { txs } = await indexer.getVirtualTxs([verdictTxid]);
    const amounts = txs
      .map((psbt) => buyerAmountOf(contract, psbt))
      .filter((n): n is number => n !== null);
    const received = amounts.length > 0 ? Math.max(...amounts) : null;
    const coin = row.paidAmount === null ? null : Number(row.paidAmount);
    if (received === null || (coin !== null && received > coin)) {
      console.log(
        `  ${row.id}: skipped (transaction ${verdictTxid} unreadable or larger than the coin)`
      );
      continue;
    }
    console.log(`  ${row.id}: ${row.verdict ?? "?"} → buyer ${received} of ${coin ?? "?"} sats`);
    if (apply) {
      const { count } = await db.payment.updateMany({
        where: { id: row.id, status: "resolved", refundedAmount: null },
        data: { refundedAmount: BigInt(received) },
      });
      written += count;
    }
  }
  if (apply) console.log(`${written} payment(s) updated`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
