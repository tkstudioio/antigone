// Which contract function spent a payment's coin, from what the Arkade indexer reports.
//
// `release` and `claim` (and `refund` and `bounce`) produce identical outputs, so the outputs alone
// cannot tell them apart: the spending input's tap leaf can. Every function of the contract is one
// leaf, stored with the payment at registration (`deriveContract(...).leaves`); the leaf the spend
// revealed names the function, and the outputs must then have that function's layout.
//
// `renew` is not an Arkade transaction but a batch registration (an intent): the indexer shows the
// coin `settledBy` a commitment and a new coin with the same script in that commitment. So the
// observed spend is either an Arkade transaction or a batch, and `classifySpend` takes both.
import { Transaction } from "@arkade-os/sdk";
import { base64, hex } from "@scure/base";
import type { ContractLeaves } from "./derive";
import type { PaymentParams } from "./params";

export type { ContractLeaves };

export type SpendFunction =
  | "release"
  | "claim"
  | "refund"
  | "partialRefund"
  | "dispute"
  | "bounce"
  | "renew"
  | "arbitrate"
  | "fallback";

/** What the server stored for a payment at registration. */
export type WatchedContract = {
  params: PaymentParams;
  /** `addressToScript(contractAddress)`. */
  openScript: string;
  /** The `PaymentDisputed` script of the same parameters. */
  disputeScript: string;
  leaves: ContractLeaves;
};

/** A coin as the indexer reports it (`getVtxos`); only these fields are read. */
export type WatchedCoin = {
  txid: string;
  vout: number;
  value: number;
  script: string;
  /** The checkpoint transaction that spent the coin ("" or absent: none). */
  spentBy?: string;
  /** The Arkade transaction that spent the checkpoint ("" or absent: none). */
  arkTxId?: string;
  /** The commitment (batch) that settled the coin ("" or absent: none). */
  settledBy?: string;
  commitmentTxIds?: string[];
  /** Created by an Arkade transaction, not a batch output (lists its ancestors' commitments). */
  isPreconfirmed?: boolean;
  /** Arkade assets the coin carries besides its sats (absent or empty: none). */
  assets?: readonly { assetId: string; amount: bigint }[];
};

/** Whether the coin carries an Arkade asset, which none of the app's spends routes. */
export function carriesAsset(coin: Pick<WatchedCoin, "assets">): boolean {
  return (coin.assets?.length ?? 0) > 0;
}

export type ObservedSpend =
  /** The Arkade transaction the coin's `arkTxId` names, base64 PSBT as `getVirtualTxs` returns it. */
  | { kind: "arkade-tx"; psbt: string }
  /** The coin was settled by a batch: the coins the indexer reports at the coin's script. */
  | { kind: "batch"; successors: WatchedCoin[] };

// The functions an Arkade transaction can run, per contract (`renew` needs a batch proof, `exit`
// is the unilateral path and pins no output).
const TX_FUNCTIONS = {
  open: ["release", "claim", "refund", "partialRefund", "dispute", "bounce"],
  disputed: ["arbitrate", "partialRefund", "refund", "fallback"],
} as const satisfies Record<"open" | "disputed", readonly SpendFunction[]>;

const EXTENSION = /^6a/; // OP_RETURN carrying the Arkade Script packet
const ANCHOR = "51024e73"; // P2A

export function contractOfScript(
  contract: WatchedContract,
  script: string
): "open" | "disputed" | null {
  if (script === contract.openScript) return "open";
  if (script === contract.disputeScript) return "disputed";
  return null;
}

/** The Arkade transaction's id, or null when `psbt` does not decode. */
export function arkTxIdOf(psbt: string): string | null {
  return decode(psbt)?.id ?? null;
}

function decode(psbt: string): Transaction | null {
  try {
    return Transaction.fromPSBT(base64.decode(psbt), {
      allowUnknown: true,
      allowUnknownOutputs: true,
    });
  } catch {
    return null;
  }
}

/**
 * The function that spent `coin`, one of the payment's two contract coins, or "unknown" (not this
 * payment's coin, a leaf of no known function, outputs that do not match it, or no renewal).
 */
export function classifySpend(
  contract: WatchedContract,
  coin: WatchedCoin,
  spend: ObservedSpend
): SpendFunction | "unknown" {
  const which = contractOfScript(contract, coin.script);
  if (!which) return "unknown";
  if (spend.kind === "batch") {
    return renewalOf(contract, coin, spend.successors).kind === "renewed" ? "renew" : "unknown";
  }

  const tx = decode(spend.psbt);
  if (!tx || !coin.spentBy) return "unknown";
  if (coin.arkTxId && tx.id !== coin.arkTxId) return "unknown";

  // The Arkade transaction spends the coin's checkpoint, whose leaf is the contract leaf itself.
  let leaf: string | null = null;
  for (let i = 0; i < tx.inputsLength; i++) {
    const input = tx.getInput(i);
    if (!input.txid || hex.encode(input.txid) !== coin.spentBy) continue;
    const scripts = input.tapLeafScript ?? [];
    if (scripts.length !== 1) return "unknown";
    leaf = hex.encode(scripts[0][1].slice(0, -1)); // drop the leaf version byte
  }
  if (!leaf) return "unknown";

  const fn = (TX_FUNCTIONS[which] as readonly SpendFunction[]).find(
    (name) => contract.leaves[which][name] === leaf
  );
  if (!fn) return "unknown";

  const outputs: string[] = [];
  for (let i = 0; i < tx.outputsLength; i++) {
    const script = tx.getOutput(i).script;
    if (!script) return "unknown";
    outputs.push(hex.encode(script));
  }
  return hasLayout(contract, fn, outputs) ? fn : "unknown";
}

/** Payout scripts in order, then the extension and the anchor (contracts/README.md). */
function hasLayout(contract: WatchedContract, fn: SpendFunction, outputs: string[]): boolean {
  if (outputs.length < 3) return false;
  const [extension, anchor] = outputs.slice(-2);
  if (!EXTENSION.test(extension) || anchor !== ANCHOR) return false;
  const payouts = outputs.slice(0, -2).join(",");
  const { merchantScript: m, buyerRefundScript: b, feeScript: f } = contract.params;
  const layouts: Record<SpendFunction, string[][]> = {
    release: [
      [m, f],
      [m, f, b],
    ],
    claim: [
      [m, f],
      [m, f, b],
    ],
    refund: [[b]],
    bounce: [[b]],
    dispute: [[contract.disputeScript]],
    arbitrate: [
      [m, b, f],
      [b, f],
      [m, f],
    ],
    // The same layouts as arbitrate; the leaf tells them apart.
    partialRefund: [
      [m, b, f],
      [b, f],
      [m, f],
    ],
    fallback: [[b, f]],
    renew: [],
  };
  return layouts[fn].some((layout) => layout.join(",") === payouts);
}

/**
 * What the buyer's refund script received in an Arkade transaction: the sum of its outputs paying
 * `buyerRefundScript` (a `refund` or `bounce`: the whole coin; a `partialRefund`: the buyer's
 * leg). Null when `psbt` does not decode.
 */
export function buyerAmountOf(contract: WatchedContract, psbt: string): number | null {
  const tx = decode(psbt);
  if (!tx) return null;
  let total = BigInt(0);
  for (let i = 0; i < tx.outputsLength; i++) {
    const out = tx.getOutput(i);
    if (out.script && hex.encode(out.script) === contract.params.buyerRefundScript) {
      total += out.amount ?? BigInt(0);
    }
  }
  return Number(total);
}

/**
 * Whether a payment's stored contract has the `partialRefund` leaf in both contracts: payments
 * created before the function existed keep their old artifacts and do not offer the action.
 * `stored` is the `contractLeaves` JSON text a payment stores at registration.
 */
export function supportsPartialRefund(stored: string | null): boolean {
  if (!stored) return false;
  try {
    const leaves = JSON.parse(stored) as Partial<ContractLeaves>;
    return Boolean(leaves.open?.partialRefund && leaves.disputed?.partialRefund);
  } catch {
    return false;
  }
}

/** What a batch did to a coin (`renewalOf`). */
export type Renewal<C extends WatchedCoin> =
  | { kind: "renewed"; coin: C }
  /** Several coins of the commitment could be this coin's renewal (see `renewalOf`). */
  | { kind: "ambiguous"; candidates: C[] }
  | { kind: "none" };

const sameOutpoint = (a: WatchedCoin, b: WatchedCoin) => a.txid === b.txid && a.vout === b.vout;
const outpointOrder = (a: WatchedCoin, b: WatchedCoin) =>
  `${a.txid}:${a.vout}`.localeCompare(`${b.txid}:${b.vout}`);

/** The coin's assets as one comparable text ("" when none). */
const assetsKey = (coin: WatchedCoin) =>
  (coin.assets ?? [])
    .map((a) => `${a.assetId}:${a.amount}`)
    .sort()
    .join(",");

/**
 * Matching bound: one renewal keeps the value, minus at most `maxRenewFee`, and the assets (the
 * covenant's `renew` checks both).
 */
function fits(maxRenewFee: number, old: WatchedCoin, next: WatchedCoin): boolean {
  return (
    Number.isSafeInteger(next.value) &&
    next.value <= old.value &&
    next.value + maxRenewFee >= old.value &&
    assetsKey(old) === assetsKey(next)
  );
}

const byValue = (a: WatchedCoin, b: WatchedCoin) => a.value - b.value;

/**
 * True when every coin of `olds` can be paired with its own coin of `news` (all with the same
 * assets, as in a `pairingGroup`). Each old coin accepts the values `[value − maxRenewFee, value]`,
 * ranges of one length, so giving the smallest old coin the smallest value it accepts, and so on
 * upwards, finds a pairing whenever there is one.
 */
function canPair(maxRenewFee: number, olds: WatchedCoin[], news: WatchedCoin[]): boolean {
  const free = [...news].sort(byValue);
  let next = 0;
  for (const old of [...olds].sort(byValue)) {
    while (next < free.length && free[next].value + maxRenewFee < old.value) next++;
    if (next === free.length || !fits(maxRenewFee, old, free[next])) return false;
    next++;
  }
  return true;
}

/**
 * The coins that matter to the pairing of `coin`: the new coins that fit it, the settled coins those
 * could also renew, the new coins that fit these, and so on. A coin outside this group (a stranger's
 * dust sent to the script) cannot change which new coin is whose.
 */
function pairingGroup<C extends WatchedCoin>(
  maxRenewFee: number,
  coin: WatchedCoin,
  others: WatchedCoin[],
  created: C[]
): { olds: WatchedCoin[]; news: C[] } {
  const olds = [coin]; // grows while it is walked
  const news: C[] = [];
  for (const old of olds) {
    for (const n of created) {
      if (news.includes(n) || !fits(maxRenewFee, old, n)) continue;
      news.push(n);
      olds.push(...others.filter((o) => !olds.includes(o) && fits(maxRenewFee, o, n)));
    }
  }
  return { olds: olds.slice(1), news };
}

/**
 * The coin a renewal of `coin` created: `coin` is settled by a commitment, and its renewal is a
 * coin of that commitment with the same script, the same assets and at most `maxRenewFee` less
 * (never more).
 *
 * Other coins at the same script (an extra coin of the payment) may be renewed in the same
 * commitment, so a candidate is kept only if the other renewed coins can still be paired with
 * their own renewals. Among those, one of exactly the old value wins: the operator charges nothing
 * in the renewal window and the SDK renews at the full value, so a coin a few sats below it is a
 * stranger's. Otherwise candidates of different values could swap roles: "ambiguous" (equal ones
 * are interchangeable; the first by outpoint is taken).
 *
 * Only batch outputs of the commitment count (not preconfirmed coins: an Arkade transaction's
 * outputs list their ancestors' commitments, so a later payment would look like a renewal), and
 * only the coins that could be the renewal of a settled one (`pairingGroup`): anybody can land a
 * coin at the script in the same commitment, and one that fits no settled coin is a stranger's,
 * not a candidate. Fewer new coins than settled ones in the group (a renewal not indexed) is
 * "ambiguous". `coins` is everything the indexer reports at the coin's script.
 */
export function renewalOf<C extends WatchedCoin>(
  contract: WatchedContract,
  coin: WatchedCoin,
  coins: C[]
): Renewal<C> {
  const commitment = coin.settledBy;
  if (!commitment || coin.arkTxId) return { kind: "none" };
  const { maxRenewFee } = contract.params;
  const sameScript = coins.filter((c) => c.script === coin.script);
  const others = sameScript.filter(
    (c) => c.settledBy === commitment && !c.arkTxId && !sameOutpoint(c, coin)
  );
  const created = sameScript.filter(
    (c) =>
      (c.commitmentTxIds ?? []).includes(commitment) &&
      c.isPreconfirmed !== true &&
      !sameOutpoint(c, coin)
  );
  const candidates = created.filter((n) => fits(maxRenewFee, coin, n)).sort(outpointOrder);
  if (candidates.length === 0) return { kind: "none" };
  // Fewer new coins than settled ones leaves no feasible candidate: ambiguous, below.
  const { olds, news } = pairingGroup(maxRenewFee, coin, others, created);
  const feasible = candidates.filter((c) =>
    canPair(
      maxRenewFee,
      olds,
      news.filter((n) => !sameOutpoint(n, c))
    )
  );
  const exact = feasible.find((c) => c.value === coin.value);
  if (exact) return { kind: "renewed", coin: exact };
  if (new Set(feasible.map((c) => c.value)).size === 1) {
    return { kind: "renewed", coin: feasible[0] };
  }
  return { kind: "ambiguous", candidates };
}

/** The renewal of `coin` when it is unambiguous (`renewalOf`), else null. */
export function renewedCoin<C extends WatchedCoin>(
  contract: WatchedContract,
  coin: WatchedCoin,
  coins: C[]
): C | null {
  const renewal = renewalOf(contract, coin, coins);
  return renewal.kind === "renewed" ? renewal.coin : null;
}
