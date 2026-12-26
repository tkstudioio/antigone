import "server-only";

import { RestIndexerProvider } from "@arkade-os/sdk";
import { OPERATOR_URL } from "@/lib/ark/operator";

/** A coin as the indexer's `getVtxos` reports it (the fields the watcher reads). */
export type IndexedCoin = {
  txid: string;
  vout: number;
  value: number;
  script: string;
  createdAt: Date;
  expiresAt?: Date;
  isSpent?: boolean;
  isSwept?: boolean;
  /** Unrolled onchain (a unilateral exit): no longer spendable in Arkade. */
  isUnrolled?: boolean;
  /** Created by an Arkade transaction and not yet settled in a batch (not a batch output). */
  isPreconfirmed?: boolean;
  /** Checkpoint transaction that spent the coin; "" when none. */
  spentBy?: string;
  /** Arkade transaction that spent the checkpoint; "" when none. */
  arkTxId?: string;
  /** Commitment that settled the coin (a batch, e.g. a renewal); "" when none. */
  settledBy?: string;
  commitmentTxIds?: string[];
  /** Arkade assets the coin carries besides its sats; absent or empty when none. */
  assets?: { assetId: string; amount: bigint }[];
};

/** The two indexer reads the watcher needs (R3: one `getVtxos` call per ≤ 200 scripts). */
export interface WatchIndexer {
  /** Every coin at these scripts, spent ones included (the provider pages the query itself). */
  getVtxos(opts: { scripts: string[] }): Promise<{ vtxos: IndexedCoin[] }>;
  /** Arkade transactions by txid, base64 PSBTs. */
  getVirtualTxs(txids: string[]): Promise<{ txs: string[] }>;
}

let indexer: WatchIndexer | undefined;

/** The operator's indexer (the same operator the contracts are derived against). */
export function getIndexer(): WatchIndexer {
  indexer ??= new RestIndexerProvider(OPERATOR_URL);
  return indexer;
}
