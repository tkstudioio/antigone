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

/** Oldest first, then by outpoint: the watcher's order (`byAge` in mutations-sync.ts). */
type Aged = { txid: string; vout: number; createdAt?: Date };
export const byAge = (a: Aged, b: Aged) =>
  (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0) ||
  outpointOf(a).localeCompare(outpointOf(b));

/** Same least lifetime as the watcher's `paid` (`MIN_PAID_LIFETIME_MS` in mutations-sync.ts). */
export const MIN_RECEIVED_LIFETIME_MS = 12 * 60 * 60 * 1000;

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
    .sort((a, b) => byAge(a.coin, b.coin));
}

/** The payment's live coins; `derived` are the scripts THIS browser derived (the SDK pages the query). */
export async function readPaymentCoins(client: Arkade, derived: Scripts): Promise<PaymentCoin[]> {
  if (!client.indexer) throw new Error("No Arkade indexer");
  const { vtxos } = await client.indexer.getVtxos({
    scripts: [derived.script, derived.disputeScript],
    spendableOnly: true,
  });
  return liveCoins(vtxos, derived);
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
 * The coin the watcher would follow among `coins`: the oldest that carries the whole amount and has
 * life enough to count as paid, else the oldest funded one. Null when none is funded.
 */
export function defaultCoin<C extends CoinFields>(
  coins: C[],
  params: PaymentParams,
  nowMs = Date.now()
): C | null {
  const funded = coins.filter((c) => isFundedValue(params, c.value)).sort(byAge);
  const sound = funded.find(
    (c) =>
      c.value >= params.amount && (c.expiresAt?.getTime() ?? 0) - nowMs >= MIN_RECEIVED_LIFETIME_MS
  );
  return sound ?? funded[0] ?? null;
}

/**
 * The receipt's view of the unspent coins at one VERIFIED script: `funded`, every funded coin (more
 * than one: the buyer paid more than once), and `coin`, the one to act on: the coin the gateway says
 * it follows (`tracked`) when it is a funded one of them, else the watcher's own choice
 * (`defaultCoin`). So neither a stale nor a false `tracked`, nor a stranger's dust, can hide or
 * replace a funded coin.
 */
export function receiptCoins<C extends CoinFields>(
  coins: C[],
  params: PaymentParams,
  tracked: string | null
): { coin: C | null; funded: C[] } {
  const funded = coins.filter((c) => isFundedValue(params, c.value));
  const own = funded.find((c) => outpointOf(c) === tracked);
  return { coin: own ?? defaultCoin(funded, params), funded };
}

/**
 * The payment's own coin among its live ones (`at`: only in that contract), for a party that signs a
 * spend of it. Only a coin that is FUNDED for the contract (at most `RENEWALS × maxRenewFee` short of
 * the amount) counts, in both contracts: `dispute` moves only a funded coin and a renewal costs
 * nothing today, while anyone can send a few hundred sats to either address. `hint` is the gateway's
 * outpoint: it only chooses among several. Stale or false, it is ignored when one funded coin is
 * there and refused when it would leave several undecided; with no hint the watcher's rule decides.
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
  const hinted = funded.find((c) => outpointOf(c.coin) === hint);
  if (hinted) return hinted;
  if (funded.length === 1) return funded[0];
  if (funded.length === 0) {
    const where = at === "disputed" ? "in the disputed contract" : "at this payment's contract";
    throw new PaymentCoinError(
      "none",
      here.length > 0
        ? `Only sums smaller than the payment sit ${where}: none of them is the payment`
        : `The Arkade operator shows no funds ${where}`
    );
  }
  if (hint === null) {
    const chosen = defaultCoin(
      funded.map((c) => c.coin),
      params
    );
    return funded.find((c) => c.coin === chosen) ?? funded[0];
  }
  throw new PaymentCoinError(
    "ambiguous",
    "Several payments sit at this contract and the gateway does not say which one this is: reload the page"
  );
}

/** Whether a coin's value is the reviewed one, give or take what renewals may have taken. */
export function isReviewedValue(params: PaymentParams, value: number, reviewed: number): boolean {
  return Math.abs(value - reviewed) <= RENEWALS * params.maxRenewFee;
}
