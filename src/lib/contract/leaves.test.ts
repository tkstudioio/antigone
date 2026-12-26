import { readFileSync } from "node:fs";
import { Transaction, decodeTapscript } from "@arkade-os/sdk";
import { base64, hex } from "@scure/base";
import { describe, expect, it } from "vitest";
import { deriveContract } from "./derive";
import { OPERATOR, PAYMENT_PARAMS as P } from "./fixtures";
import { CONTRACT_VERSIONS } from "./versions";

// Who must sign each leaf, as Bitcoin sees it: the facts behind "What the contract cannot enforce"
// (docs/contract.md). Everything else a function requires is checked by the operator only.

const NAMES = new Map([
  [P.merchantPk.slice(2), "merchant"],
  [P.buyerPk.slice(2), "buyer"],
  [P.arbiterPk.slice(2), "arbiter"],
]);

/** The signers of a leaf ("operator": any key that is no party's) and its relative delay. */
function signersOf(leaf: string) {
  const { params } = decodeTapscript(hex.decode(leaf)) as {
    params: { pubkeys: Uint8Array[]; timelock?: { type: string; value: bigint } };
  };
  const signers = params.pubkeys.map((key) => NAMES.get(hex.encode(key)) ?? "operator");
  return params.timelock ? [...signers, `after ${params.timelock.value} s`] : signers;
}

const signers = (leaves: Record<string, string>) =>
  Object.fromEntries(Object.entries(leaves).map(([name, leaf]) => [name, signersOf(leaf)]));

describe("the keys of every leaf", () => {
  for (const version of CONTRACT_VERSIONS) {
    it(`${version.label}: the operator alone on the keyless ones, both parties on exit`, async () => {
      const { leaves } = await deriveContract(P, OPERATOR, version);
      const exit = ["merchant", "buyer", `after ${OPERATOR.exitDelay} s`];
      expect(signers(leaves.open)).toEqual({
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
      });
      expect(signers(leaves.disputed)).toEqual({
        arbitrate: ["arbiter", "operator"],
        partialRefund: ["merchant", "buyer", "operator"],
        refund: ["merchant", "operator"],
        fallback: ["operator"],
        renew: ["operator"],
        exit,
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
