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
  "release" | "claim" | "refund" | "dispute" | "bounce" | "renew" | "arbitrate" | "fallback";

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
};

export type ObservedSpend =
  /** The Arkade transaction the coin's `arkTxId` names, base64 PSBT as `getVirtualTxs` returns it. */
  | { kind: "arkade-tx"; psbt: string }
  /** The coin was settled by a batch: the coins the indexer reports at the coin's script. */
  | { kind: "batch"; successors: WatchedCoin[] };

// The functions an Arkade transaction can run, per contract (`renew` needs a batch proof, `exit`
// is the unilateral path and pins no output).
const TX_FUNCTIONS = {
  open: ["release", "claim", "refund", "dispute", "bounce"],
  disputed: ["arbitrate", "refund", "fallback"],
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
    return renewedCoin(contract, coin, spend.successors) ? "renew" : "unknown";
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
    fallback: [[b, f]],
    renew: [],
  };
  return layouts[fn].some((layout) => layout.join(",") === payouts);
}

/**
 * The coin a renewal of `coin` created: settled by a commitment, a coin of that commitment with
 * the same script and at most `maxRenewFee` less (never more). Among several, the largest.
 */
export function renewedCoin<C extends WatchedCoin>(
  contract: WatchedContract,
  coin: WatchedCoin,
  successors: C[]
): C | null {
  if (!coin.settledBy || coin.arkTxId) return null;
  const candidates = successors.filter(
    (next) =>
      next.script === coin.script &&
      !(next.txid === coin.txid && next.vout === coin.vout) &&
      (next.commitmentTxIds ?? []).includes(coin.settledBy!) &&
      Number.isSafeInteger(next.value) &&
      next.value <= coin.value &&
      next.value + contract.params.maxRenewFee >= coin.value
  );
  candidates.sort((a, b) => b.value - a.value);
  return candidates[0] ?? null;
}
