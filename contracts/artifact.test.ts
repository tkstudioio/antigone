import { readFileSync } from "node:fs";
import { arkade } from "@arkade-os/sdk";
import { describe, expect, it } from "vitest";
import { PAYMENT_ARTIFACT_TEXT, PAYMENT_DISPUTED_ARTIFACT_TEXT } from "./artifacts.generated";
import {
  CONTRACT_ARTIFACTS,
  GENERATED_ARCHIVE,
  GENERATED_ARTIFACTS,
  compilePaymentContracts,
  readArchive,
  renderGeneratedArchive,
  renderGeneratedArtifacts,
  serializeArtifact,
} from "./compile";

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

  it("are bundled as generated text equal to the json files, byte for byte", () => {
    expect(PAYMENT_ARTIFACT_TEXT).toBe(committedText(CONTRACT_ARTIFACTS.open));
    expect(PAYMENT_DISPUTED_ARTIFACT_TEXT).toBe(committedText(CONTRACT_ARTIFACTS.disputed));
    expect(committedText(GENERATED_ARTIFACTS)).toBe(
      renderGeneratedArtifacts(
        committedText(CONTRACT_ARTIFACTS.open),
        committedText(CONTRACT_ARTIFACTS.disputed)
      )
    );
  });

  it("keep every earlier version, bundled as generated text equal to contracts/archive/", () => {
    const archive = readArchive();
    expect(archive.map((v) => v.label)).toContain("v1");
    expect(committedText(GENERATED_ARCHIVE)).toBe(renderGeneratedArchive(archive));
    // An archived version is never the current one: archive the artifacts BEFORE changing a contract.
    for (const v of archive) {
      expect(v.artifact === committedText(CONTRACT_ARTIFACTS.open)).toBe(false);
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
      ["release", "claim", "refund", "partialRefund", "dispute", "bounce", "renew", "exit"].sort()
    );
    expect(Object.keys(disputed.functions).sort()).toEqual(
      ["arbitrate", "partialRefund", "refund", "fallback", "renew", "exit"].sort()
    );
    for (const artifact of [openArtifact, disputedArtifact]) {
      expect(artifact.constructorInputs.map((input: { name: string }) => input.name)).toEqual(
        CONSTRUCTOR
      );
    }
  });
});
