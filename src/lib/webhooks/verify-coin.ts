// The check that money exists, for merchants (docs/merchant/webhooks.md#check-the-coin). NO
// server-only import: merchants copy this file with `sign.ts`.
//
// `verifyPaymentEvent` proves who sent an event and that the contract it names pays the merchant. It
// does NOT prove anybody paid: whoever holds the webhook secret (a leak, or the gateway itself) can
// announce `payment.paid` for a perfectly good contract nobody funded. The coin on the operator's
// indexer is the evidence, and this reads it without asking the gateway.
import { ArkAddress, RestIndexerProvider } from "@arkade-os/sdk";
import { hex } from "@scure/base";
import type { PaymentEvent } from "./sign";

/** The fields of a coin this check reads, as the SDK's indexer reports them. */
export type EvidenceCoin = {
  txid: string;
  vout: number;
  value: number;
  script: string;
  expiresAt?: Date;
  isSpent?: boolean;
  spentBy?: string;
  arkTxId?: string;
  settledBy?: string;
  isSwept?: boolean;
  isUnrolled?: boolean;
  assets?: readonly unknown[];
};

export interface CoinIndexer {
  getVtxos(query: { scripts: string[] }): Promise<{ vtxos: EvidenceCoin[] }>;
}

export type PaymentCoinResult =
  | { ok: true; coin: { outpoint: string; value: number } }
  | {
      ok: false;
      /**
       * - `no-coin`: nothing was ever sent to the contract address: do not ship.
       * - `underfunded`: only coins below the contract's amount.
       * - `unsafe`: a coin with the amount that cannot be counted on (swept, taken out of Arkade,
       *   close to its expiry, or carrying an Arkade asset). One close to its expiry is renewed by
       *   the gateway within minutes: check again.
       * - `spent`: a coin with the amount was there and has moved on (released, refunded, disputed):
       *   read the payment's current status before acting.
       */
      reason: "no-coin" | "underfunded" | "unsafe" | "spent";
    };

/**
 * 12 hours, the least the gateway accepts before it calls a payment `paid`: only a renewal keeps a
 * coin alive until it is claimed, and that takes the renewal job some time.
 */
export const COIN_LIFETIME_MS = 12 * 60 * 60 * 1000;

export type VerifyPaymentCoinOptions = {
  /** The Arkade operator's URL, from YOUR configuration, never from the event or the gateway. */
  indexerUrl: string;
  /**
   * Refuse a coin with less than this left before its batch expiry. Default {@link COIN_LIFETIME_MS},
   * the gateway's own rule for `payment.paid`.
   */
  minLifetimeMs?: number;
  /** Instead of `indexerUrl`'s provider (tests). */
  indexer?: CoinIndexer;
  now?: Date;
};

/**
 * Reads the coins at the event's contract address from the Arkade indexer and answers whether an
 * unspent one carries the contract's whole amount. Pass the event {@link verifyPaymentEvent}
 * RETURNED: that function re-derives `contractAddress` from the contract's parameters, so the
 * address read here is the one of a contract that pays you. Throws when the event has no contract or
 * the indexer cannot be read: treat that as "not proven" and let the gateway retry.
 */
export async function verifyPaymentCoin(
  event: PaymentEvent,
  {
    indexerUrl,
    minLifetimeMs = COIN_LIFETIME_MS,
    indexer,
    now = new Date(),
  }: VerifyPaymentCoinOptions
): Promise<PaymentCoinResult> {
  const { contractAddress, params } = event.data;
  if (!contractAddress || !params)
    throw new Error("The event has no contract to look for a coin at");
  if (!indexer && !indexerUrl)
    throw new Error("options.indexerUrl (the Arkade operator) is required");
  const source: CoinIndexer = indexer ?? new RestIndexerProvider(indexerUrl);
  const script = hex.encode(ArkAddress.decode(contractAddress).pkScript);
  const { vtxos } = await source.getVtxos({ scripts: [script] });

  const coins = vtxos.filter((coin) => coin.script === script);
  if (coins.length === 0) return { ok: false, reason: "no-coin" };
  // Each coin on its own, as the contract judges them: two halves are not a payment.
  const whole = coins.filter((c) => Number.isSafeInteger(c.value) && c.value >= params.amount);
  if (whole.length === 0) return { ok: false, reason: "underfunded" };

  const unspent = whole.filter((c) => !(c.isSpent || c.spentBy || c.arkTxId || c.settledBy));
  const safe = unspent.find(
    (c) =>
      !c.isSwept &&
      !c.isUnrolled &&
      !c.assets?.length &&
      c.expiresAt !== undefined &&
      c.expiresAt.getTime() - now.getTime() >= minLifetimeMs
  );
  if (safe) return { ok: true, coin: { outpoint: `${safe.txid}:${safe.vout}`, value: safe.value } };
  return { ok: false, reason: unspent.length > 0 ? "unsafe" : "spent" };
}
