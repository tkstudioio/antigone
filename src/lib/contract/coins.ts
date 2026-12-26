import type { Arkade, VirtualCoin } from "@arkade-os/sdk";
import { carriesAsset } from "./classify";
import { RENEWALS } from "./fee";
import type { PaymentParams } from "./params";
import { isCoinSpent, isFundedValue, type ContractName } from "./spend";

// Which coin a browser acts on. NO server-only import. The gateway's `coinOutpoint` can be stale or
// a lie, so a browser reads the coins at the scripts it derived itself from the operator's indexer
// and uses the gateway's outpoint only to choose among several of them.

type Scripts = { script: string; disputeScript: string };

/** A coin that can be spent now, and which of the payment's two contracts holds it. */
export type PaymentCoin<C = VirtualCoin> = { coin: C; at: ContractName };

type CoinFields = Pick<VirtualCoin, "txid" | "vout" | "value"> &
  Partial<Omit<VirtualCoin, "txid" | "vout" | "value">>;

export const outpointOf = (coin: { txid: string; vout: number }) => `${coin.txid}:${coin.vout}`;

const homeOf = (coin: CoinFields, scripts: Scripts): ContractName | null => {
  const script = coin.script?.toLowerCase();
  if (script === scripts.script) return "open";
  return script === scripts.disputeScript ? "disputed" : null;
};

/**
 * The coins of `vtxos` this app can still spend: at one of the two scripts, unspent, not swept or
 * past their expiry, and without a foreign asset (no spend of the app can move one). Oldest first.
 */
export function liveCoins<C extends CoinFields>(
  vtxos: C[],
  scripts: Scripts,
  nowMs = Date.now()
): PaymentCoin<C>[] {
  return vtxos
    .flatMap((coin) => {
      const at = homeOf(coin, scripts);
      const dead =
        isCoinSpent(coin) ||
        coin.isSwept ||
        (coin.expiresAt && coin.expiresAt.getTime() <= nowMs) ||
        carriesAsset(coin);
      return at && !dead ? [{ coin, at }] : [];
    })
    .sort((a, b) => (a.coin.createdAt?.getTime() ?? 0) - (b.coin.createdAt?.getTime() ?? 0));
}

/** Every coin ever at the two scripts, as the indexer reports it now (the SDK pages the query). */
async function readAt(client: Arkade, scripts: Scripts, spendableOnly: boolean) {
  if (!client.indexer) throw new Error("No Arkade indexer");
  const { vtxos } = await client.indexer.getVtxos({
    scripts: [scripts.script, scripts.disputeScript],
    ...(spendableOnly ? { spendableOnly } : {}),
  });
  return vtxos;
}

/** The payment's live coins; `derived` are the scripts THIS browser derived. */
export async function readPaymentCoins(client: Arkade, derived: Scripts): Promise<PaymentCoin[]> {
  return liveCoins(await readAt(client, derived, true), derived);
}

/** Every coin at the payment's scripts, spent ones included. */
export function readPaymentHistory(client: Arkade, derived: Scripts): Promise<VirtualCoin[]> {
  return readAt(client, derived, false);
}

/** No coin of the payment can be acted on, or it cannot be told which one. */
export class PaymentCoinError extends Error {
  constructor(
    readonly reason: "none" | "ambiguous" | "not-extra",
    message: string
  ) {
    super(message);
    this.name = "PaymentCoinError";
  }
}

/**
 * The payment's own coin among its live ones (`at`: only in that contract). `hint` is the
 * gateway's outpoint: it only chooses among several FUNDED coins. A stale or false hint is ignored
 * when one funded coin is there, and refused when it would decide between several without naming
 * one. A coin that is not funded (anyone can send dust to the address) is taken only when nothing
 * funded is there and the hint names it.
 */
export function pickPaymentCoin<C extends CoinFields>(input: {
  coins: PaymentCoin<C>[];
  params: PaymentParams;
  hint: string | null;
  at?: ContractName;
}): PaymentCoin<C> {
  const { params, hint, at } = input;
  const here = input.coins.filter((c) => !at || c.at === at);
  const funded = here.filter((c) => isFundedValue(params, c.coin.value));
  const hinted = (funded.length > 0 ? funded : here).find((c) => outpointOf(c.coin) === hint);
  if (hinted) return hinted;
  if (funded.length === 1) return funded[0];
  if (funded.length === 0) {
    throw new PaymentCoinError(
      "none",
      at === "disputed"
        ? "The Arkade operator shows no funds in the disputed contract"
        : "The Arkade operator shows no funds at this payment's contract"
    );
  }
  throw new PaymentCoinError(
    "ambiguous",
    "Several payments sit at this contract and the gateway does not say which one this is: reload the page"
  );
}

/**
 * An EXTRA coin (a second payment) the gateway lists. While the payment itself should still have
 * its coin (`mainLive`), the only funded coin there is the payment, not an extra: refused, so a
 * false list cannot make the merchant refund the payment as a surplus.
 */
export function pickExtraCoin<C extends CoinFields>(input: {
  coins: PaymentCoin<C>[];
  params: PaymentParams;
  outpoint: string;
  mainLive: boolean;
}): PaymentCoin<C> {
  const found = input.coins.find((c) => outpointOf(c.coin) === input.outpoint);
  if (!found) throw new PaymentCoinError("none", "This extra payment is no longer there");
  const funded = input.coins.filter((c) => isFundedValue(input.params, c.coin.value));
  if (input.mainLive && funded.length === 1 && funded[0] === found) {
    throw new PaymentCoinError(
      "not-extra",
      "The network shows only one payment here: this is the payment itself, not an extra one"
    );
  }
  return found;
}

/** Whether a coin's value is the reviewed one, give or take what renewals may have taken. */
export function isReviewedValue(params: PaymentParams, value: number, reviewed: number): boolean {
  return Math.abs(value - reviewed) <= RENEWALS * params.maxRenewFee;
}

/** Same least lifetime as the watcher's `paid` (`MIN_PAID_LIFETIME_MS` in mutations-sync.ts). */
export const MIN_RECEIVED_LIFETIME_MS = 12 * 60 * 60 * 1000;

/**
 * What the network says about "did the customer pay the whole amount?", from every coin ever at the
 * payment's scripts (`readPaymentHistory`):
 * - `held`: a live open coin carries the whole amount and is not about to expire;
 * - `settled`: such a coin was there and was spent, and nothing funded is left at either contract
 *   (paid out, or refunded by the merchant's own signature);
 * - `none`: anything else, a dispute included.
 */
export function receivedState(
  vtxos: CoinFields[],
  scripts: Scripts,
  params: PaymentParams,
  nowMs = Date.now()
): "held" | "settled" | "none" {
  const live = liveCoins(vtxos, scripts, nowMs);
  const whole = (coin: CoinFields) => coin.value >= params.amount;
  if (
    live.some(
      ({ coin, at }) =>
        at === "open" &&
        whole(coin) &&
        (coin.expiresAt?.getTime() ?? 0) - nowMs >= MIN_RECEIVED_LIFETIME_MS
    )
  ) {
    return "held";
  }
  const funded = vtxos.filter((c) => isFundedValue(params, c.value) && !carriesAsset(c));
  const disputed = funded.some((c) => homeOf(c, scripts) === "disputed");
  const open = funded.filter((c) => homeOf(c, scripts) === "open");
  const allSpent = open.every((c) => isCoinSpent(c));
  return !disputed && allSpent && open.some(whole) ? "settled" : "none";
}
