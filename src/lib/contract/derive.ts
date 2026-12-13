import {
  Arkade,
  CSVMultisigTapscript,
  arkade,
  networks,
  type IndexerProvider,
  type OperatorInfo,
} from "@arkade-os/sdk";
import { hex } from "@scure/base";
import type { NetworkName } from "@/lib/ark/operator";
import type { PaymentParams } from "./params";
import { CURRENT_VERSION, type ContractArtifacts } from "./versions";

// The artifact texts a payment stores, parsed once per version: one source for server, serverless
// and browser. The default is the current version; a payment registered on an older one is derived
// with that version's texts from the registry (`versions.ts`).
const parsedArtifacts = new Map<string, { open: unknown; disputed: unknown }>();
function parseArtifacts(texts: ContractArtifacts) {
  const key = texts.artifact + "\u0000" + texts.disputedArtifact;
  let parsed = parsedArtifacts.get(key);
  if (!parsed) {
    parsed = { open: JSON.parse(texts.artifact), disputed: JSON.parse(texts.disputedArtifact) };
    parsedArtifacts.set(key, parsed);
  }
  return parsed;
}

export type DeriveOperator = {
  /** 33-byte compressed hex. */
  signerPubkey: string;
  /** 33-byte compressed hex; the operator's signer key on mutinynet. */
  emulatorPubkey: string;
  /** Unilateral exit delay, seconds. */
  exitDelay: number;
  network: NetworkName;
};

export type DerivedContract = {
  /** The Arkade address the buyer pays: the open contract. */
  address: string;
  /** Its output script, hex `5120…`: store it, never re-derive it in a tick. */
  script: string;
  /** The address `dispute` must pay: the disputed contract with the same parameters. */
  disputeAddress: string;
  disputeScript: string;
  /**
   * Each function's tap leaf script (hex, without the leaf version byte), per contract: what a
   * spend reveals, so the watcher can tell which function spent a coin (`classifySpend`).
   * Stored with the payment at registration, like the two scripts.
   */
  leaves: ContractLeaves;
};

/** Function name → tap leaf script hex, for both contracts of a payment. */
export type ContractLeaves = {
  open: Record<string, string>;
  disputed: Record<string, string>;
};

function leavesOf(contract: {
  vtxoScript: { compiled: { name: string; leafScript: Uint8Array }[] };
}) {
  return Object.fromEntries(
    contract.vtxoScript.compiled.map((fn) => [fn.name, hex.encode(fn.leafScript)])
  );
}

const KEY = /^0[23][0-9a-f]{64}$/;
const SCRIPT = /^5120[0-9a-f]{64}$/;
const BYTES32 = /^[0-9a-f]{64}$/;

function field(name: string, value: string, pattern: RegExp): string {
  if (!pattern.test(value)) throw new Error(`invalid payment parameter ${name}`);
  return value;
}

const xOnly = (name: string, value: string) => hex.decode(field(name, value, KEY)).slice(1);

const scriptPubKey = (name: string, value: string) => ({
  program: hex.decode(field(name, value, SCRIPT)).slice(2),
  version: BigInt(1), // no BigInt literals: tsconfig targets ES2017
});

/** The constructor arguments of both contracts, as the SDK takes them. Throws on bad formats. */
export function toContractArgs(params: PaymentParams) {
  return {
    amount: BigInt(params.amount),
    fee: BigInt(params.fee),
    merchantPk: xOnly("merchantPk", params.merchantPk),
    buyerPk: xOnly("buyerPk", params.buyerPk),
    arbiterPk: xOnly("arbiterPk", params.arbiterPk),
    merchantScript: scriptPubKey("merchantScript", params.merchantScript),
    buyerRefundScript: scriptPubKey("buyerRefundScript", params.buyerRefundScript),
    feeScript: scriptPubKey("feeScript", params.feeScript),
    claimAt: BigInt(params.claimAt),
    arbitrateBy: BigInt(params.arbitrateBy),
    renewalWindow: BigInt(params.renewalWindow),
    maxRenewFee: BigInt(params.maxRenewFee),
    paymentRef: hex.decode(field("paymentRef", params.paymentRef, BYTES32)),
  };
}

/**
 * An `Arkade` client that knows `operator` without contacting it: the info comes through a stub
 * provider. Enough to derive contracts and to assemble (`.build()`) a spend; `extras.indexer`
 * resolves the previous Arkade transaction a covenant spend carries when the coin does not bring
 * it (`sourceTx`). It cannot submit anything.
 */
export async function offlineClient(
  operator: DeriveOperator,
  extras: { indexer?: Pick<IndexerProvider, "getVtxos" | "getVirtualTxs"> } = {}
): Promise<Arkade> {
  const signer = hex.decode(operator.signerPubkey).slice(1);
  // The SDK validates the operator's checkpoint script at connect; no address depends on it.
  const checkpoint = CSVMultisigTapscript.encode({
    timelock: { type: "seconds", value: BigInt(operator.exitDelay) },
    pubkeys: [signer],
  });
  const info = {
    signerPubkey: operator.signerPubkey,
    unilateralExitDelay: BigInt(operator.exitDelay),
    network: operator.network,
    checkpointTapscript: hex.encode(checkpoint.script),
    deprecatedSigners: [],
  } as unknown as OperatorInfo;
  return Arkade.connect({
    arkade: { getInfo: async () => info },
    network: networks[operator.network],
    emulatorPubkey: operator.emulatorPubkey,
    ...(extras.indexer ? { indexer: extras.indexer } : {}),
  });
}

/**
 * The address and script of a payment's contracts, with the SDK's own classes: the result is
 * exactly what `client.contract(program, args)` gives a client connected to this operator.
 *
 * Async because `Arkade` can only be built through `Arkade.connect`, which awaits the operator's
 * info. The operator is not contacted here (`offlineClient`): the buyer's browser derives from
 * numbers it fetched itself and never from the gateway's word. `artifacts` are the payment's
 * contract version (default: the current one); callers take them from the bundled registry
 * (`findContractVersion`), never from the server.
 */
export async function deriveContract(
  params: PaymentParams,
  operator: DeriveOperator,
  artifacts: ContractArtifacts = CURRENT_VERSION
): Promise<DerivedContract> {
  const args = toContractArgs(params);
  const client = await offlineClient(operator);
  const parsed = parseArtifacts(artifacts);

  const open = arkade.programFromArtifact(parsed.open as never, {
    contracts: [parsed.disputed as never],
  });
  const disputed = arkade.programFromArtifact(parsed.disputed as never);
  const openContract = client.contract(open, args);
  const disputedContract = client.contract(disputed, args);
  return {
    address: openContract.address,
    script: hex.encode(openContract.pkScript),
    disputeAddress: disputedContract.address,
    disputeScript: hex.encode(disputedContract.pkScript),
    leaves: { open: leavesOf(openContract), disputed: leavesOf(disputedContract) },
  };
}
