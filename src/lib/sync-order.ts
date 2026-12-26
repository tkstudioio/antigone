import type { WatchRow } from "@/lib/backend/mutations-sync";

type Row = Pick<WatchRow, "status" | "coinOutpoint" | "extraCoins">;

/** Payments whose contract holds, or held, a coin: money to follow, not a checkout to wait for. */
const holdsCoin = (row: Row) =>
  row.status === "paid" || row.status === "disputed" || Boolean(row.coinOutpoint || row.extraCoins);

function chunked<T>(rows: T[], size: number, random: () => number): T[][] {
  const start = Math.floor(random() * Math.ceil(rows.length / size)) * size;
  const rotated = [...rows.slice(start), ...rows.slice(0, start)];
  const chunks: T[][] = [];
  for (let i = 0; i < rotated.length; i += size) chunks.push(rotated.slice(i, i + size));
  return chunks;
}

/**
 * The order in which a periodic job syncs its payments, in chunks of `size`, so that a run which
 * cannot reach them all is still fair: two chunks of payments with a coin for each chunk of unpaid
 * checkouts (which cost an attacker nothing to pile up), each kind starting at a random chunk so
 * that no payment is out of reach of every run.
 */
export function syncOrder<T extends Row>(
  rows: T[],
  size: number,
  random: () => number = Math.random
): T[][] {
  const coins = chunked(rows.filter(holdsCoin), size, random);
  const waiting = chunked(
    rows.filter((row) => !holdsCoin(row)),
    size,
    random
  );
  const order: T[][] = [];
  while (coins.length > 0 || waiting.length > 0) {
    order.push(...coins.splice(0, 2), ...waiting.splice(0, 1));
  }
  return order;
}
