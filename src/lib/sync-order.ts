/**
 * The kinds of watched payments, by what is at stake (docs/lifecycle.md):
 * - `due`: a coin a job must act on now (claim, fallback, renewal), or one never read;
 * - `money`: any other payment with a coin;
 * - `waiting`: a checkout waiting for its coin, or a coin to bounce;
 * - `tail`: an expired checkout that may still be paid late.
 */
export type WatchTier = "due" | "money" | "waiting" | "tail";

export type WatchItem = { id: string; tier: WatchTier };

/**
 * Payments per `syncRows` call. One with a coin may read transactions one after the other (a spend
 * the watcher cannot classify is read again on every run, ~130 ms each), so few go together. One
 * without a coin costs its share of a single `getVtxos`: 100 payments are 200 scripts, one call.
 */
export const CHUNK_SIZE: Record<WatchTier, number> = {
  due: 25,
  money: 25,
  waiting: 100,
  tail: 100,
};

/** The items in chunks of one kind each, in the order given. */
export function chunkItems(items: WatchItem[]): string[][] {
  const chunks: string[][] = [];
  let tier: WatchTier | null = null;
  for (const item of items) {
    const last = chunks[chunks.length - 1];
    if (!last || item.tier !== tier || last.length >= CHUNK_SIZE[item.tier]) {
      chunks.push([item.id]);
      tier = item.tier;
    } else {
      last.push(item.id);
    }
  }
  return chunks;
}
