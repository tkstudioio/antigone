import { readFileSync } from "node:fs";
import { arkade } from "@arkade-os/sdk";
import { describe, expect, it } from "vitest";
import { CONTRACT_ARTIFACTS, compilePaymentContracts, serializeArtifact } from "./compile";

const committedText = (path: string) => readFileSync(path, "utf8");
const committed = (path: string) => JSON.parse(committedText(path));

const CONSTRUCTOR = [
  "amount",
  "fee",
  "merchantPk",
  "buyerPk",
  "arbiterPk",
  "merchantScript",
  "buyerRefundScript",
  "feeScript",
  "claimAt",
  "arbitrateBy",
  "renewalWindow",
  "maxRenewFee",
  "paymentRef",
];

describe("payment contract artifacts", () => {
  it("are what the sources compile to, byte for byte apart from the compile time", async () => {
    const { open, disputed } = await compilePaymentContracts();
    for (const [path, fresh] of [
      [CONTRACT_ARTIFACTS.disputed, disputed.artifact],
      [CONTRACT_ARTIFACTS.open, open.artifact],
    ] as const) {
      // `updatedAt` is the only field a recompile changes; codeHash and fingerprint exclude it.
      const sameTime = { ...fresh, updatedAt: committed(path).updatedAt };
      expect(committedText(path)).toBe(serializeArtifact(sameTime));
    }
  });

  it("compile without warnings", async () => {
    const { open, disputed } = await compilePaymentContracts();
    expect([...disputed.diagnostics, ...open.diagnostics]).toEqual([]);
  });

  it("load together, with the constructor and functions of the brief", () => {
    const disputedArtifact = committed(CONTRACT_ARTIFACTS.disputed);
    const openArtifact = committed(CONTRACT_ARTIFACTS.open);
    const open = arkade.programFromArtifact(openArtifact, { contracts: [disputedArtifact] });
    const disputed = arkade.programFromArtifact(disputedArtifact);

    expect(openArtifact.contractName).toBe("PaymentOpen");
    expect(disputedArtifact.contractName).toBe("PaymentDisputed");
    expect(Object.keys(open.functions).sort()).toEqual(
      ["release", "claim", "refund", "dispute", "bounce", "renew", "exit"].sort()
    );
    expect(Object.keys(disputed.functions).sort()).toEqual(
      ["arbitrate", "refund", "fallback", "renew", "exit"].sort()
    );
    for (const artifact of [openArtifact, disputedArtifact]) {
      expect(artifact.constructorInputs.map((input: { name: string }) => input.name)).toEqual(
        CONSTRUCTOR
      );
    }
  });
});
