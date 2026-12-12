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
};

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

/** Matching bound: one renewal keeps the value, minus at most `maxRenewFee`. */
function fits(maxRenewFee: number, old: WatchedCoin, next: WatchedCoin): boolean {
  return (
    Number.isSafeInteger(next.value) &&
    next.value <= old.value &&
    next.value + maxRenewFee >= old.value
  );
}

/** True when every coin of `olds` can be paired with its own coin of `news`. */
function canPair(maxRenewFee: number, olds: WatchedCoin[], news: WatchedCoin[]): boolean {
  if (olds.length === 0) return true;
  const [first, ...rest] = olds;
  return news.some(
    (n, i) =>
      fits(maxRenewFee, first, n) &&
      canPair(
        maxRenewFee,
        rest,
        news.filter((_, j) => j !== i)
      )
  );
}

/** Coins renewed together beyond which the pairing is not searched (it is then ambiguous). */
const MAX_PAIRED = 8;

/**
 * The coin a renewal of `coin` created: `coin` is settled by a commitment, and its renewal is a
 * coin of that commitment with the same script and at most `maxRenewFee` less (never more).
 *
 * Other coins at the same script (an extra coin of the payment) may be renewed in the same
 * commitment, so a candidate is kept only if the other renewed coins can still be paired with
 * their own renewals. When the kept candidates do not all carry the same value, the coins could
 * swap roles: "ambiguous" (equal values are interchangeable; the first by outpoint is taken).
 *
 * Only batch outputs of the commitment count (not preconfirmed coins: an Arkade transaction's
 * outputs list their ancestors' commitments, so a later payment would look like a renewal), and
 * there must be exactly one per coin the commitment settled at this script; any other count is
 * "ambiguous" (a renewal not indexed, or a coin that boarded into the same batch).
 * `coins` is everything the indexer reports at the coin's script.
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
  const news = sameScript.filter(
    (c) =>
      (c.commitmentTxIds ?? []).includes(commitment) &&
      c.isPreconfirmed !== true &&
      !sameOutpoint(c, coin)
  );
  const candidates = news.filter((n) => fits(maxRenewFee, coin, n)).sort(outpointOrder);
  if (candidates.length === 0) return { kind: "none" };
  if (news.length !== others.length + 1) return { kind: "ambiguous", candidates };
  if (others.length >= MAX_PAIRED) {
    return new Set(candidates.map((c) => c.value)).size === 1
      ? { kind: "renewed", coin: candidates[0] }
      : { kind: "ambiguous", candidates };
  }
  const feasible = candidates.filter((c) =>
    canPair(
      maxRenewFee,
      others,
      news.filter((n) => !sameOutpoint(n, c))
    )
  );
  if (feasible.length > 0 && new Set(feasible.map((c) => c.value)).size === 1) {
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
