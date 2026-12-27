import { readFileSync } from "node:fs";
import { Transaction, arkade, decodeTapscript } from "@arkade-os/sdk";
import { base64, hex } from "@scure/base";
import { describe, expect, it } from "vitest";
import { offlineClient, toContractArgs } from "./derive";
import { OPERATOR, PAYMENT_PARAMS as P } from "./fixtures";
import { CONTRACT_VERSIONS, type ContractVersion } from "./versions";

// Who must sign each leaf, as Bitcoin sees it: the facts behind "What the contract cannot enforce"
// (docs/contract.md). Everything else a function requires is checked by the operator only.

type Leaf = { name: string; leafScript: Uint8Array; arkadeScript?: Uint8Array };

const PARTIES = new Map([
  [P.merchantPk.slice(2), "merchant"],
  [P.buyerPk.slice(2), "buyer"],
  [P.arbiterPk.slice(2), "arbiter"],
]);

/** The signers of a leaf, then its relative delay. The operator signs with its key tweaked by the
 * function's own script; any other key is reported as it is. */
function signersOf({ leafScript, arkadeScript }: Leaf): string[] {
  const { params } = decodeTapscript(leafScript) as {
    params: { pubkeys: Uint8Array[]; timelock?: { value: bigint } };
  };
  const operator =
    arkadeScript &&
    hex.encode(
      arkade.computeArkadeScriptPublicKey(hex.decode(OPERATOR.signerPubkey), arkadeScript)
    );
  const signers = params.pubkeys.map((pubkey) => {
    const key = hex.encode(pubkey);
    return key === operator ? "operator" : (PARTIES.get(key) ?? `unknown ${key}`);
  });
  return params.timelock ? [...signers, `after ${params.timelock.value} s`] : signers;
}

async function signers(version: ContractVersion) {
  const client = await offlineClient(OPERATOR);
  const disputed = JSON.parse(version.disputedArtifact);
  const open = arkade.programFromArtifact(JSON.parse(version.artifact), { contracts: [disputed] });
  const of = (program: typeof open) =>
    Object.fromEntries(
      (client.contract(program, toContractArgs(P)).vtxoScript.compiled as Leaf[]).map((leaf) => [
        leaf.name,
        signersOf(leaf),
      ])
    );
  return { open: of(open), disputed: of(arkade.programFromArtifact(disputed)) };
}

describe("the keys of every leaf", () => {
  for (const version of CONTRACT_VERSIONS) {
    it(`${version.label}: the operator alone on the keyless ones, both parties on exit`, async () => {
      const exit = ["merchant", "buyer", `after ${OPERATOR.exitDelay} s`];
      expect(await signers(version)).toEqual({
        open: {
          release: version.buyerOnlyRelease
            ? ["buyer", "operator"]
            : ["merchant", "buyer", "operator"],
          claim: ["operator"],
          refund: ["merchant", "operator"],
          partialRefund: ["merchant", "buyer", "operator"],
          dispute: ["buyer", "operator"],
          bounce: ["operator"],
          renew: ["operator"],
          exit,
        },
        disputed: {
          arbitrate: ["arbiter", "operator"],
          partialRefund: ["merchant", "buyer", "operator"],
          refund: ["merchant", "operator"],
          fallback: ["operator"],
          renew: ["operator"],
          exit,
        },
      });
    });
  }
});

describe("what the indexer publishes", () => {
  // Real mutinynet spends, as the indexer returned them: no key is missing, so anybody who reads
  // them can put them (and the coins they create) on-chain.
  for (const name of ["open.claim", "open.release", "open.dispute-fallback", "disputed.fallback"]) {
    it(`${name}: a fully signed transaction`, () => {
      const { psbt } = JSON.parse(
        readFileSync(`src/lib/contract/__fixtures__/${name}.json`, "utf8")
      ) as { psbt: string };
      const tx = Transaction.fromPSBT(base64.decode(psbt), {
        allowUnknown: true,
        allowUnknownOutputs: true,
      });
      tx.finalize();
      expect(tx.extract().length).toBeGreaterThan(0);
    });
  }
});
