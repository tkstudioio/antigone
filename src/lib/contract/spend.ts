import {
  Arkade,
  Transaction,
  arkade,
  networks,
  type Identity,
  type VirtualCoin,
} from "@arkade-os/sdk";
import { base64, hex } from "@scure/base";
import { OPERATOR_URL, type NetworkName } from "../ark/operator";
import { readContractArtifacts } from "./artifacts";
import { toContractArgs } from "./derive";
import { CONTRACT_DUST, RENEWALS } from "./fee";
import type { PaymentParams } from "./params";

// Spend builders for every function of the payment contract (contracts/README.md): the exact
// payouts each function's script checks, in order. The SDK appends the Arkade Script extension
// output (OP_RETURN, value 0) and the P2A anchor (value 0), so a transaction has payouts + 2
// outputs, which is what each function pins. A keyless spend with a wrong output is refused by the
// operator; a signed one would be signed as built, so these must be exact.

/** The contract's own dust constant (`DUST` in both `.ark` files), not the operator's. */
export { CONTRACT_DUST };

/** The functions a spend can go through (`exit` is a unilateral exit, not built here). */
export type FunctionName =
  | "release"
  | "claim"
  | "refund"
  | "partialRefund"
  | "dispute"
  | "bounce"
  | "arbitrate"
  | "fallback"
  | "renew";

/** Which of the payment's two contracts holds the coin. */
export type ContractName = "open" | "disputed";

/**
 * The functions two parties sign (`.send()` cannot: the SDK refuses a leaf with two user keys):
 * `partialRefund`, and `release` of the contract versions before it became buyer-only (legacy).
 */
export const TWO_PARTY: readonly FunctionName[] = ["release", "partialRefund"];

/** The functions no person signs: the gateway's tick (or anyone) submits them. */
export const KEYLESS: readonly FunctionName[] = ["claim", "bounce", "fallback", "renew"];

/**
 * The coin a spend consumes. `script` (hex) is checked against the contract the spend names;
 * `sourceTx` (the raw Arkade transaction that created it) spares the indexer lookup at assembly.
 * `renew` needs the coin as the indexer reports it (a `VirtualCoin`).
 */
export type SpendCoin = {
  txid: string;
  vout: number;
  value: number;
  script?: string;
  expiresAt?: Date;
  isSwept?: boolean;
  sourceTx?: Uint8Array;
} & Partial<Omit<VirtualCoin, "txid" | "vout" | "value" | "script">>;

/** One payout: output script (hex) and sats. */
export type Payout = { script: string; amount: number };

/** True when both lists pay the same scripts the same amounts, in order. */
export const sameOutputs = (a: Payout[], b: Payout[]) =>
  a.length === b.length && a.every((o, i) => o.script === b[i].script && o.amount === b[i].amount);

export type UnsignedSpend = {
  fn: FunctionName;
  /** The contract the coin is at. */
  at: ContractName;
  params: PaymentParams;
  vtxo: SpendCoin;
  /** The payouts in order, without the SDK's extension output and anchor. */
  outputs: Payout[];
  /** `arbitrate` and `partialRefund` only: the witness argument (the merchant's share). */
  merchantShare?: number;
  /**
   * `renew` only: the least the renewed output may carry (V − maxRenewFee). The stock SDK
   * (0.5.20) renews only when the operator charges nothing, so the output is V (`outputs`).
   */
  minRenewedValue?: number;
};

export type SpendContext = {
  params: PaymentParams;
  vtxo: SpendCoin;
  /** The contract the coin is at; `refund` and `renew` exist on both (default `open`). */
  at?: ContractName;
  /** `dispute` only: the payment's `PaymentDisputed` script (hex), as stored at registration. */
  disputeScript?: string;
  /** `arbitrate` and `partialRefund` only. */
  split?: { merchantShare: number };
};

/** Thrown when a spend would break its function's script (the operator would refuse it). */
export class SpendRefusedError extends Error {
  constructor(fn: FunctionName, reason: string) {
    super(`${fn}: ${reason}`);
    this.name = "SpendRefusedError";
  }
}

const HOME: Partial<Record<FunctionName, ContractName>> = {
  release: "open",
  claim: "open",
  dispute: "open",
  bounce: "open",
  arbitrate: "disputed",
  fallback: "disputed",
};

/** The contract's `funded`: short of `amount` by at most RENEWALS × maxRenewFee. */
export function isFundedValue(params: PaymentParams, value: number): boolean {
  return BigInt(params.amount) - BigInt(value) <= BigInt(RENEWALS) * BigInt(params.maxRenewFee);
}

const isSats = (value: number) => Number.isSafeInteger(value) && value > 0;

/**
 * The spend of `ctx.vtxo` through `fn`, with exactly the payouts `fn`'s script requires. Throws
 * `SpendRefusedError` when the script would refuse it (e.g. `bounce` of a funded coin, `claim` of
 * one that is not funded, an arbitration share the contract forbids). Time conditions (`claimAt`,
 * `arbitrateBy`, the renewal window) are left to the operator's clock.
 */
export function buildSpend(fn: FunctionName, ctx: SpendContext): UnsignedSpend {
  const { params, vtxo } = ctx;
  const refuse = (reason: string) => new SpendRefusedError(fn, reason);
  const V = vtxo.value;
  if (!isSats(V)) throw refuse(`coin value ${V} is not a positive integer`);
  const home = HOME[fn];
  const at = ctx.at ?? home ?? "open";
  if (home && at !== home) {
    throw refuse(`spends a ${home === "open" ? "PaymentOpen" : "PaymentDisputed"} coin`);
  }
  const { amount, fee, merchantScript, feeScript, buyerRefundScript } = params;
  const spend = (outputs: Payout[], extra: Partial<UnsignedSpend> = {}): UnsignedSpend => ({
    fn,
    at,
    params,
    vtxo,
    outputs,
    ...extra,
  });

  switch (fn) {
    case "release":
    case "claim": {
      if (!isFundedValue(params, V)) throw refuse("the coin is not funded");
      const surplus = V - amount;
      if (surplus > CONTRACT_DUST) {
        return spend([
          { script: merchantScript, amount: amount - fee },
          { script: feeScript, amount: fee },
          { script: buyerRefundScript, amount: surplus },
        ]);
      }
      return spend([
        { script: merchantScript, amount: V - fee },
        { script: feeScript, amount: fee },
      ]);
    }
    case "refund":
      return spend([{ script: buyerRefundScript, amount: V }]);
    case "bounce":
      if (isFundedValue(params, V)) throw refuse("the coin is funded: it can only settle");
      return spend([{ script: buyerRefundScript, amount: V }]);
    case "dispute":
      if (!ctx.disputeScript) throw refuse("needs the payment's disputeScript");
      if (!isFundedValue(params, V)) throw refuse("the coin is not funded");
      return spend([{ script: ctx.disputeScript, amount: V }]);
    case "arbitrate":
    case "partialRefund": {
      // One layout for both (splitPayout in the two .ark files): the arbiter's verdict, or the
      // split the merchant and the buyer both sign.
      if (!ctx.split) throw refuse("needs the split (merchantShare)");
      const m = ctx.split.merchantShare;
      const b = V - fee - m;
      if (!Number.isSafeInteger(m) || m < 0 || b < 0) throw refuse("negative share");
      if (!(m <= amount - fee || (b === 0 && V - amount <= CONTRACT_DUST))) {
        throw refuse("merchant share above amount − fee");
      }
      if (m !== 0 && m <= CONTRACT_DUST) throw refuse("merchant share at or below dust");
      if (b !== 0 && b <= CONTRACT_DUST) throw refuse("buyer share at or below dust");
      // V == fee: [fee] alone would be 3 outputs where the script pins 4.
      if (m === 0 && b === 0) throw refuse("no share for either party (the coin is only the fee)");
      const payouts: Payout[] = [];
      if (m > 0) payouts.push({ script: merchantScript, amount: m });
      if (b > 0) payouts.push({ script: buyerRefundScript, amount: b });
      payouts.push({ script: feeScript, amount: fee });
      return spend(payouts, { merchantShare: m });
    }
    case "fallback":
      // The script accepts any buyer output, but one below dust cannot be created.
      if (V - fee < CONTRACT_DUST) throw refuse("the buyer's output would be below dust");
      return spend([
        { script: buyerRefundScript, amount: V - fee },
        { script: feeScript, amount: fee },
      ]);
    case "renew":
      if (!vtxo.script) throw refuse("needs the coin's script");
      return spend([{ script: vtxo.script, amount: V }], {
        minRenewedValue: V - params.maxRenewFee,
      });
  }
}

// --- Assembly through the SDK -----------------------------------------------------------------

type ArkadeContract = ReturnType<Arkade["contract"]>;
type ArkadeTransactionBuilder = arkade.ArkadeTransactionBuilder;

/** The artifact texts a payment stored at creation (default: the ones bundled in the app). */
export type SpendArtifacts = { artifact: string; disputedArtifact: string };

const programs = new Map<string, ReturnType<typeof loadPrograms>>();

function loadPrograms(texts: SpendArtifacts) {
  const disputed: unknown = JSON.parse(texts.disputedArtifact);
  return {
    open: arkade.programFromArtifact(JSON.parse(texts.artifact) as never, {
      contracts: [disputed as never],
    }),
    disputed: arkade.programFromArtifact(disputed as never),
  };
}

function programsOf(texts: SpendArtifacts) {
  const key = texts.artifact + "\u0000" + texts.disputedArtifact;
  let loaded = programs.get(key);
  if (!loaded) {
    loaded = loadPrograms(texts);
    programs.set(key, loaded);
  }
  return loaded;
}

/**
 * The spend's contract on `client`, derived from the payment's parameters. Throws when the coin's
 * script is not given or is not that contract's, or when a `dispute` pays anything but the
 * disputed contract of the same parameters: a spend is never built (or signed) against a script
 * the parameters do not give.
 */
export function contractOf(
  client: Arkade,
  spend: UnsignedSpend,
  artifacts: SpendArtifacts = readContractArtifacts()
): ArkadeContract {
  const loaded = programsOf(artifacts);
  const args = toContractArgs(spend.params);
  const contract = client.contract(loaded[spend.at], args);
  const script = hex.encode(contract.pkScript);
  if (!spend.vtxo.script) {
    throw new SpendRefusedError(spend.fn, "the coin's script is required to check it");
  }
  if (spend.vtxo.script.toLowerCase() !== script) {
    throw new SpendRefusedError(spend.fn, `coin is not at the ${spend.at} contract's script`);
  }
  if (spend.fn === "dispute") {
    const disputed = hex.encode(client.contract(loaded.disputed, args).pkScript);
    if (spend.outputs[0]?.script !== disputed) {
      throw new SpendRefusedError(spend.fn, "output 0 must pay the disputed contract");
    }
  }
  return contract;
}

/** The SDK builder of an Arkade-transaction spend (every function but `renew`). */
export function spendBuilder(
  client: Arkade,
  spend: UnsignedSpend,
  artifacts?: SpendArtifacts
): ArkadeTransactionBuilder {
  if (spend.fn === "renew") {
    throw new SpendRefusedError("renew", "a renewal is an intent, not an Arkade transaction");
  }
  const contract = contractOf(client, spend, artifacts);
  const functions = contract.functions as Record<
    string,
    (args?: { arkadeScript?: bigint[] }) => ArkadeTransactionBuilder
  >;
  const call =
    spend.fn === "arbitrate" || spend.fn === "partialRefund"
      ? functions[spend.fn]({ arkadeScript: [BigInt(spend.merchantShare ?? 0)] })
      : functions[spend.fn]();
  let builder = call.from(spend.vtxo as VirtualCoin);
  for (const out of spend.outputs) builder = builder.to(hex.decode(out.script), BigInt(out.amount));
  return builder;
}

/**
 * The unsigned Arkade transaction and its checkpoints (no submission): what the signed paths
 * (`release`, `refund`, `dispute`, `arbitrate`) hand to their signers.
 */
export async function buildUnsignedTx(
  client: Arkade,
  spend: UnsignedSpend,
  artifacts?: SpendArtifacts
): Promise<{ arkTx: Transaction; checkpoints: Transaction[] }> {
  return spendBuilder(client, spend, artifacts).build();
}

// --- Two-party spends: release and partialRefund (R-P2-8, R-P2-32) ---------------------------
// `.send()` refuses a leaf with two user keys, so these go: build → each party signs input 0 of the
// Arkade transaction → submitTx → each party signs input 0 of every returned checkpoint →
// finalizeTx. PSBTs travel as base64 between the parties.

/** `signer` signs input 0 of a base64 PSBT (the Arkade transaction or one checkpoint). */
export async function cosignInput0(psbt: string, signer: Pick<Identity, "sign">): Promise<string> {
  const signed = await signer.sign(Transaction.fromPSBT(base64.decode(psbt)), [0]);
  return base64.encode(signed.toPSBT());
}

type SubmitTx = {
  submitTx(
    signedArkTx: string,
    checkpointTxs: string[]
  ): Promise<{ arkTxid: string; finalArkTx: string; signedCheckpointTxs: string[] }>;
};
type FinalizeTx = { finalizeTx(arkTxid: string, finalCheckpointTxs: string[]): Promise<void> };

/** Submits the fully signed Arkade transaction; the operator answers with its checkpoints. */
export async function submitCosigned(
  provider: SubmitTx,
  signedArkTx: string,
  checkpoints: string[]
): Promise<{ arkTxid: string; finalArkTx: string; checkpoints: string[] }> {
  const res = await provider.submitTx(signedArkTx, checkpoints);
  return { arkTxid: res.arkTxid, finalArkTx: res.finalArkTx, checkpoints: res.signedCheckpointTxs };
}

/** Finalizes with every checkpoint signed by every party. */
export async function finalizeCosigned(
  provider: FinalizeTx,
  arkTxid: string,
  checkpoints: string[]
): Promise<void> {
  await provider.finalizeTx(arkTxid, checkpoints);
}

// One round per party (R-P2-32, settled live on mutinynet in Task 2.10). A party may sign the
// checkpoints `build()` returns BEFORE submission: they are the very transactions the operator
// returns (same txids), so the signatures carry over. The first party signs once and stores a
// `SignedRelease` (the buyer, for a `release`; the merchant, for a `partialRefund`); the second
// rebuilds the same spend from the verified parameters and the coin, signs ITS OWN build, copies
// only the first party's signatures into it, submits and finalizes alone. Nobody ever signs a PSBT
// someone else assembled.

/** The first party's half of a two-party spend: the Arkade transaction and every checkpoint, input 0 signed. */
export type SignedRelease = { psbt: string; checkpoints: string[] };
/** The merchant's half of a partial refund (same shape: the merchant signs first). */
export type SignedPartialRefund = SignedRelease;

/** The first party's half does not match the spend this browser builds: never co-signed. */
export class ReleaseMismatchError extends Error {
  constructor(reason: string, fn: FunctionName = "release") {
    super(`${fn}: ${reason}`);
    this.name = "ReleaseMismatchError";
  }
}

/** Who signs first for each two-party function. */
const FIRST_SIGNER: Record<string, string> = { release: "buyer", partialRefund: "merchant" };

/**
 * The first party signed a spend of another coin than the payment's current one (a renewal, or
 * the watcher moved on): nothing is signed; that party must sign again.
 */
export class ReleaseStaleCoinError extends ReleaseMismatchError {
  constructor(fn: FunctionName = "release") {
    const who = FIRST_SIGNER[fn] ?? "other party";
    super(`the coin changed since the ${who} signed (renewed); the ${who} must sign again`, fn);
    this.name = "ReleaseStaleCoinError";
  }
}

const b64 = (tx: Transaction) => base64.encode(tx.toPSBT());
const fromB64 = (psbt: string) => Transaction.fromPSBT(base64.decode(psbt));
/** The coins a spend's checkpoints spend ("txid:vout", sorted): the coins it moves. */
const coinsOf = (checkpoints: Transaction[]) =>
  checkpoints
    .map((cp) => {
      const input = cp.getInput(0);
      return `${input.txid ? hex.encode(input.txid) : ""}:${input.index}`;
    })
    .sort()
    .join(",");

function assertTwoParty(spend: UnsignedSpend, allowed: FunctionName): void {
  if (spend.fn !== allowed) throw new SpendRefusedError(spend.fn, `not a ${allowed}`);
}

/** `signer` signs input 0 of the two-party spend and of each of its checkpoints, before submission. */
async function presignTwoParty(
  client: Arkade,
  spend: UnsignedSpend,
  signer: Pick<Identity, "sign">,
  artifacts?: SpendArtifacts
): Promise<SignedRelease> {
  if (!TWO_PARTY.includes(spend.fn)) throw new SpendRefusedError(spend.fn, "not a two-party spend");
  const { arkTx, checkpoints } = await buildUnsignedTx(client, spend, artifacts);
  return {
    psbt: await cosignInput0(b64(arkTx), signer),
    checkpoints: await Promise.all(checkpoints.map((cp) => cosignInput0(b64(cp), signer))),
  };
}

/** The buyer's presignature of a release (once). */
export async function presignRelease(
  client: Arkade,
  spend: UnsignedSpend,
  signer: Pick<Identity, "sign">,
  artifacts?: SpendArtifacts
): Promise<SignedRelease> {
  assertTwoParty(spend, "release");
  return presignTwoParty(client, spend, signer, artifacts);
}

/** The merchant's presignature of a partial refund: the merchant decides the split and signs first. */
export async function presignPartialRefund(
  client: Arkade,
  spend: UnsignedSpend,
  signer: Pick<Identity, "sign">,
  artifacts?: SpendArtifacts
): Promise<SignedPartialRefund> {
  assertTwoParty(spend, "partialRefund");
  return presignTwoParty(client, spend, signer, artifacts);
}

type TapScriptSig = NonNullable<ReturnType<Transaction["getInput"]>["tapScriptSig"]>[number];
const sigId = ([key, sig]: TapScriptSig) =>
  hex.encode(key.pubKey) + hex.encode(key.leafHash) + hex.encode(sig);

/** Input 0 signatures of `from` that `keep` accepts, added to `into` (same transaction). */
function mergeSigs(into: Transaction, from: Transaction, keep: (sig: TapScriptSig) => boolean) {
  const have = into.getInput(0).tapScriptSig ?? [];
  const seen = new Set(have.map(sigId));
  const add = (from.getInput(0).tapScriptSig ?? []).filter((s) => keep(s) && !seen.has(sigId(s)));
  if (add.length > 0) into.updateInput(0, { tapScriptSig: [...have, ...add] });
}

/**
 * The second party's half of a two-party spend (one round): rebuild the spend from `spend` (built
 * with `buildSpend` from VERIFIED parameters and the coin as the indexer reports it), require the
 * first party's transaction and checkpoints to be exactly that build (same txids: same inputs and
 * outputs) and to carry a signature by `firstPk`, then sign this browser's own build, add only the
 * first party's signatures, submit, and finalize with the operator's checkpoints plus both
 * parties' signatures. Throws `ReleaseMismatchError` (nothing signed or sent) on any difference.
 */
async function cosignTwoParty(
  client: Arkade,
  spend: UnsignedSpend,
  first: SignedRelease,
  signer: Pick<Identity, "sign">,
  firstPk: string,
  options: { provider?: SubmitTx & FinalizeTx; artifacts?: SpendArtifacts } = {}
): Promise<{ arkTxid: string }> {
  if (!TWO_PARTY.includes(spend.fn)) throw new SpendRefusedError(spend.fn, "not a two-party spend");
  const fn = spend.fn;
  const who = FIRST_SIGNER[fn];
  const { arkTx, checkpoints } = await buildUnsignedTx(client, spend, options.artifacts);
  const firstKey = hex.encode(hex.decode(firstPk).slice(1)).toLowerCase();
  const byFirst = ([key]: TapScriptSig) => hex.encode(key.pubKey).toLowerCase() === firstKey;

  let theirs: Transaction;
  let theirCheckpoints: Transaction[];
  try {
    theirs = fromB64(first.psbt);
    theirCheckpoints = first.checkpoints.map(fromB64);
  } catch {
    throw new ReleaseMismatchError(`the ${who}'s half is not a valid PSBT`, fn);
  }
  if (theirs.id !== arkTx.id) {
    if (coinsOf(theirCheckpoints) !== coinsOf(checkpoints)) throw new ReleaseStaleCoinError(fn);
    throw new ReleaseMismatchError(`the ${who} signed another transaction than this one`, fn);
  }
  if (
    theirCheckpoints.length !== checkpoints.length ||
    theirCheckpoints.some((cp, i) => cp.id !== checkpoints[i].id)
  ) {
    throw new ReleaseMismatchError(`the ${who}'s checkpoints are not this transaction's`, fn);
  }
  for (const tx of [theirs, ...theirCheckpoints]) {
    if (!(tx.getInput(0).tapScriptSig ?? []).some(byFirst)) {
      throw new ReleaseMismatchError(`the ${who}'s signature is missing`, fn);
    }
  }

  // This browser's own build, signed by the second party, plus the first party's signatures only.
  const ours = fromB64(await cosignInput0(b64(arkTx), signer));
  mergeSigs(ours, theirs, byFirst);
  const ourCheckpoints: Transaction[] = [];
  for (const [i, cp] of checkpoints.entries()) {
    const signed = fromB64(await cosignInput0(b64(cp), signer));
    mergeSigs(signed, theirCheckpoints[i], byFirst);
    ourCheckpoints.push(signed);
  }

  const provider = options.provider ?? (client.arkProvider as unknown as SubmitTx & FinalizeTx);
  const submitted = await submitCosigned(provider, b64(ours), ourCheckpoints.map(b64)).catch(
    (error: unknown) => {
      throw sayBusy(error);
    }
  );
  // The operator's checkpoints carry its signature; add both parties' (it may have kept them).
  const finals = submitted.checkpoints.map((psbt) => {
    const tx = fromB64(psbt);
    const own = ourCheckpoints.find((cp) => cp.id === tx.id);
    if (!own) throw new ReleaseMismatchError("the operator returned an unknown checkpoint", fn);
    mergeSigs(tx, own, () => true);
    return b64(tx);
  });
  await finalizeCosigned(provider, submitted.arkTxid, finals);
  return { arkTxid: submitted.arkTxid };
}

type CosignOptions = { provider?: SubmitTx & FinalizeTx; artifacts?: SpendArtifacts };

/**
 * The merchant's half of a release (one round): the buyer signed first. See `cosignTwoParty`.
 */
export async function cosignRelease(
  client: Arkade,
  spend: UnsignedSpend,
  buyer: SignedRelease,
  signer: Pick<Identity, "sign">,
  buyerPk: string,
  options: CosignOptions = {}
): Promise<{ arkTxid: string }> {
  assertTwoParty(spend, "release");
  return cosignTwoParty(client, spend, buyer, signer, buyerPk, options);
}

/**
 * The buyer's half of a partial refund (one round): the merchant chose the split and signed first;
 * the buyer rebuilds that split from its own verified view, requires the merchant's PSBTs to be
 * exactly its build, signs its own, submits and finalizes. See `cosignTwoParty`.
 */
export async function cosignPartialRefund(
  client: Arkade,
  spend: UnsignedSpend,
  merchant: SignedPartialRefund,
  signer: Pick<Identity, "sign">,
  merchantPk: string,
  options: CosignOptions = {}
): Promise<{ arkTxid: string }> {
  assertTwoParty(spend, "partialRefund");
  return cosignTwoParty(client, spend, merchant, signer, merchantPk, options);
}

// --- Keyless submission (R4) ------------------------------------------------------------------

/** What a keyless submission did: a transaction (or a renewal's commitment), or nothing. */
export type SubmitOutcome =
  | { kind: "submitted"; txid: string }
  /** The coin was already spent or is gone (another run, or anyone, got there first). */
  | { kind: "duplicate"; reason: string };

/** The operator charges for a renewal, which the stock SDK cannot pay (R-P2-7): never spent. */
export class RenewFeeError extends Error {
  constructor(readonly sats: number) {
    super(`the operator charges ${sats} sats for this renewal`);
    this.name = "RenewFeeError";
  }
}

/**
 * The coin is registered in an intent: a renewal under way, or one abandoned, which may hold the coin
 * for as long as the operator keeps it (nobody can withdraw it: the contract's `renew` accepts no
 * `delete`). It is neither spent nor renewed: nothing moved, and the same spend may go through later.
 */
export class CoinBusyError extends Error {
  constructor(readonly reason: string) {
    super(
      "A renewal of these funds has started and is not finished: nothing was sent. Try again in a few minutes; if this lasts, contact support"
    );
    this.name = "CoinBusyError";
  }
}

/**
 * True for an operator error meaning the coin is registered in an intent, so not spendable now.
 * "duplicated input" is what a second registration of it answers (SDK 0.5.20, `safeRegisterIntent`);
 * "duplicated input vin N" is the asset parser's, about something else.
 */
export function isCoinBusyError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === "VTXO_ALREADY_REGISTERED" ||
    /VTXO_ALREADY_REGISTERED|already registered|duplicated input(?! vin)/i.test(error.message)
  );
}

const DUPLICATE_NAMES = new Set(["VTXO_ALREADY_SPENT", "VTXO_NOT_FOUND"]);
// "duplicated offchain tx <txid>" is mutinynet's answer to the same Arkade transaction submitted
// twice (Task 2.9 live check), under the generic INVALID_ARK_PSBT name.
const DUPLICATE_TEXT =
  /VTXO_ALREADY_SPENT|VTXO_NOT_FOUND|already spent|duplicated offchain tx|vtxo[^\n]*not found|not found[^\n]*vtxo/i;

/**
 * True for an operator error meaning the coin is already spent or gone, or the very same
 * transaction was already submitted. A registered coin is not (`isCoinBusyError`).
 */
export function isDuplicateSpendError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return DUPLICATE_NAMES.has(error.name) || DUPLICATE_TEXT.test(error.message);
}

/** The operator's error as the app says it: a `CoinBusyError` for a busy coin, else unchanged. */
const sayBusy = (error: unknown) =>
  isCoinBusyError(error) && !(error instanceof CoinBusyError)
    ? new CoinBusyError((error as Error).message)
    : error;

/** What a refused submission means: `duplicate`, or throws (`CoinBusyError` for a busy coin). */
function outcomeOfError(error: unknown): SubmitOutcome {
  if (isDuplicateSpendError(error)) return { kind: "duplicate", reason: (error as Error).message };
  throw sayBusy(error);
}

/** The fee in the SDK's refusal of a paid renewal, or null for any other error. */
export function renewFeeOf(error: unknown): number | null {
  if (!(error instanceof Error)) return null;
  const match = /charges (\d+) sats?, which a covenant renewal cannot pay/.exec(error.message);
  return match ? Number(match[1]) : null;
}

/**
 * An `Arkade` client connected to the operator. With no identity (the jobs, the buyer's and the
 * merchant's keyless renewals) it is enough for every keyless spend: the operator runs the script
 * and cosigns. With the merchant's `identity` (a browser only) `.send()` signs a `refund`.
 */
export async function connectSpendClient(
  options: { operatorUrl?: string; network?: NetworkName; identity?: Identity } = {}
): Promise<Arkade> {
  return Arkade.connect({
    service: { operatorUrl: options.operatorUrl ?? OPERATOR_URL },
    network: networks[options.network ?? "mutinynet"],
    ...(options.identity ? { identity: options.identity } : {}),
  });
}

/** The unspent coins at `script` (a payment's verified open script), from the indexer. */
export async function readOpenCoins(script: string): Promise<VirtualCoin[]> {
  const client = await connectSpendClient();
  if (!client.indexer) throw new Error("No Arkade indexer");
  const { vtxos } = await client.indexer.getVtxos({ scripts: [script], spendableOnly: true });
  return vtxos;
}

/**
 * A coin the indexer reports as spent in any way: by an Arkade transaction (`spentBy`, `arkTxId`),
 * settled into a batch (`settledBy`, e.g. renewed) or unrolled onchain. The one rule shared by the
 * watcher, the jobs and the browsers. The indexer reports "" for an unset field.
 */
export function isCoinSpent(coin: {
  isSpent?: boolean;
  spentBy?: string;
  arkTxId?: string;
  settledBy?: string;
  isUnrolled?: boolean;
}): boolean {
  return Boolean(coin.isSpent || coin.spentBy || coin.arkTxId || coin.settledBy || coin.isUnrolled);
}

/**
 * A coin put on-chain (unrolled) before any spend of the contract or renewal moved it: only `exit`
 * is left, merchant and buyer together, which no part of the app builds (docs/contract.md). An old
 * coin unrolled AFTER its spend is not stranded: its money had moved on.
 */
export function isStranded(coin: {
  isUnrolled?: boolean;
  arkTxId?: string;
  settledBy?: string;
}): boolean {
  return Boolean(coin.isUnrolled && !coin.arkTxId && !coin.settledBy);
}

/**
 * The coin at `outpoint` (`txid:vout`) as the operator's indexer reports it NOW, never the
 * gateway's word, and which of the payment's two contracts it is at (`derived`: the scripts the
 * browser derived from VERIFIED parameters). Throws a user-facing error when the outpoint is
 * malformed, the coin is unknown, spent (`isCoinSpent`), swept or past its expiry, or it is at
 * neither script.
 */
export async function readContractCoin(
  client: Arkade,
  derived: { script: string; disputeScript: string },
  outpoint: string
): Promise<{ coin: VirtualCoin; at: ContractName }> {
  const match = /^([0-9a-f]{64}):(\d{1,9})$/.exec(outpoint);
  if (!match) throw new Error("Malformed coin outpoint");
  const point = { txid: match[1], vout: Number(match[2]) };
  if (!client.indexer) throw new Error("No Arkade indexer");
  const { vtxos } = await client.indexer.getVtxos({ outpoints: [point] });
  const coin = vtxos.find((v) => v.txid === point.txid && v.vout === point.vout);
  if (!coin) throw new Error("The Arkade operator does not know this coin");
  if (isCoinSpent(coin)) throw new Error("This coin is already spent");
  if (coin.isSwept || (coin.expiresAt && coin.expiresAt.getTime() <= Date.now())) {
    throw new Error("This coin has expired (past its batch expiry): it can no longer be spent");
  }
  const script = coin.script?.toLowerCase();
  if (script === derived.script) return { coin, at: "open" };
  if (script === derived.disputeScript) return { coin, at: "disputed" };
  throw new Error("This coin is not at the payment's contract");
}

/**
 * The merchant's `refund` (signed by the merchant's key, from its browser): the whole coin back to
 * the buyer's refund script. `spend` comes from `buildSpend("refund")` on verified parameters and
 * the coin as the indexer reports it; `client` carries the merchant's identity.
 */
export async function submitRefund(
  client: Arkade,
  spend: UnsignedSpend,
  artifacts?: SpendArtifacts
): Promise<{ txid: string }> {
  if (spend.fn !== "refund") throw new SpendRefusedError(spend.fn, "not a refund");
  if (!client.identity) throw new SpendRefusedError("refund", "needs the merchant's key");
  try {
    const res = await spendBuilder(client, spend, artifacts).send();
    return { txid: res.txid };
  } catch (error) {
    throw sayBusy(error);
  }
}

/**
 * The buyer's `dispute` (signed by the buyer's key, from its browser): the whole coin into the
 * payment's disputed contract. `spend` comes from `buildSpend("dispute")` with the `disputeScript`
 * the browser derived itself; `client` carries the buyer's identity. `contractOf` refuses a spend
 * whose output 0 is not the disputed contract of the same parameters. A coin the operator already
 * reports spent returns `duplicate` (e.g. the buyer retried after a lost response).
 */
export async function submitDispute(
  client: Arkade,
  spend: UnsignedSpend,
  artifacts?: SpendArtifacts
): Promise<SubmitOutcome> {
  if (spend.fn !== "dispute") throw new SpendRefusedError(spend.fn, "not a dispute");
  if (!client.identity) throw new SpendRefusedError("dispute", "needs the buyer's key");
  try {
    const res = await spendBuilder(client, spend, artifacts).send();
    return { kind: "submitted", txid: res.txid };
  } catch (error) {
    return outcomeOfError(error);
  }
}

/**
 * The buyer's `release` on a contract version where it needs the buyer and the operator only
 * (`ContractVersion.buyerOnlyRelease`): pays the merchant, the fee and any surplus back to the
 * buyer, the outputs `buildSpend("release")` fixed. `client` carries the buyer's identity; `spend`
 * comes from verified parameters and the coin read from the indexer. On an older version (the leaf
 * also needs the merchant) `.send()` cannot sign it: use `presignRelease` and the merchant's
 * `cosignRelease`. A coin the operator already reports spent returns `duplicate`.
 */
export async function submitRelease(
  client: Arkade,
  spend: UnsignedSpend,
  artifacts?: SpendArtifacts
): Promise<SubmitOutcome> {
  if (spend.fn !== "release") throw new SpendRefusedError(spend.fn, "not a release");
  if (!client.identity) throw new SpendRefusedError("release", "needs the buyer's key");
  try {
    const res = await spendBuilder(client, spend, artifacts).send();
    return { kind: "submitted", txid: res.txid };
  } catch (error) {
    return outcomeOfError(error);
  }
}

/**
 * The arbiter's `arbitrate` (signed by the arbiter's key, from its browser): splits a disputed coin
 * as `buildSpend("arbitrate")` fixed it. `spend` is built from parameters the browser re-derived
 * and the coin as the indexer reports it; `client` carries the arbiter's identity (the leaf needs
 * the arbiter's and the operator's signatures). A coin the operator already reports spent returns
 * `duplicate` (e.g. a retry after a lost response).
 */
export async function submitArbitrate(
  client: Arkade,
  spend: UnsignedSpend,
  artifacts?: SpendArtifacts
): Promise<SubmitOutcome> {
  if (spend.fn !== "arbitrate") throw new SpendRefusedError(spend.fn, "not an arbitrate");
  if (!client.identity) throw new SpendRefusedError("arbitrate", "needs the arbiter's key");
  try {
    const res = await spendBuilder(client, spend, artifacts).send();
    return { kind: "submitted", txid: res.txid };
  } catch (error) {
    return outcomeOfError(error);
  }
}

/**
 * Submits a keyless spend (`claim`, `bounce`, `fallback`, `renew`) with no key. A coin already
 * spent or gone is a `duplicate` (two runs, or anyone, may submit the same spend), never an error.
 * `renew` registers one intent for this coin alone (`renewProgramContractOutputs`); a renewal the
 * operator charges for throws `RenewFeeError` (nothing is spent), a coin registered in a renewal
 * `CoinBusyError` (for `renew` too: it is registered, not renewed). Any other refusal throws.
 */
export async function submitUnsigned(
  spend: UnsignedSpend,
  options: { client?: Arkade; artifacts?: SpendArtifacts; signal?: AbortSignal } = {}
): Promise<SubmitOutcome> {
  if (!KEYLESS.includes(spend.fn)) {
    throw new SpendRefusedError(spend.fn, "needs a signature: not a keyless spend");
  }
  const client = options.client ?? (await connectSpendClient());
  try {
    if (spend.fn === "renew") {
      const contract = contractOf(client, spend, options.artifacts);
      const res = await arkade.renewProgramContractOutputs(
        client,
        [{ contract, coin: spend.vtxo as VirtualCoin }],
        options.signal ? { signal: options.signal } : {}
      );
      return { kind: "submitted", txid: res.commitmentTxid };
    }
    const res = await spendBuilder(client, spend, options.artifacts).send();
    return { kind: "submitted", txid: res.txid };
  } catch (error) {
    const sats = renewFeeOf(error);
    if (sats !== null) throw new RenewFeeError(sats);
    return outcomeOfError(error);
  }
}
