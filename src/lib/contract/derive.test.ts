import { Arkade, arkade, networks, type OperatorInfo } from "@arkade-os/sdk";
import { hex } from "@scure/base";
import { describe, expect, it } from "vitest";
import disputedArtifact from "../../../contracts/payment_disputed.artifact.json";
import openArtifact from "../../../contracts/payment.artifact.json";
import { deriveContract } from "./derive";
import { OPERATOR, PAYMENT_PARAMS } from "./fixtures";
import type { PaymentParams } from "./params";

// The mutinynet operator's real GET /v1/info (2026-12-08), in the SDK's OperatorInfo shape.
const REAL_INFO = {
  signerPubkey: "03301078808e4f7bc0dadfe29e34b1df8eaf0108ef06b1722274075ebc107a127a",
  forfeitPubkey: "02dfcaec558c7e78cf3e38b898ba8a43cfb5727266bae32c5c5b3aeb32c558aa0b",
  checkpointTapscript:
    "03080040b27520dfcaec558c7e78cf3e38b898ba8a43cfb5727266bae32c5c5b3aeb32c558aa0bac",
  network: "mutinynet",
  unilateralExitDelay: BigInt(2048),
  boardingExitDelay: BigInt(604672),
  dust: BigInt(330),
  deprecatedSigners: [
    {
      pubkey: "03fa73c6e4876ffb2dfc961d763cca9abc73d4b88efcb8f5e7ff92dc55e9aa553d",
      cutoffDate: BigInt(1782000000),
    },
    {
      pubkey: "03f823b9b2febc81f4af967e77aed2f541cbd3397c6d8f5a72e32eb7b471af889a",
      cutoffDate: BigInt(0),
    },
  ],
} as unknown as OperatorInfo;

const REAL_OPERATOR = {
  signerPubkey: REAL_INFO.signerPubkey,
  emulatorPubkey: REAL_INFO.signerPubkey,
  exitDelay: 2048,
  network: "mutinynet" as const,
};

// Constructor arguments built by hand, independent of toContractArgs.
function handArgs(p: PaymentParams) {
  const xonly = (k: string) => hex.decode(k).slice(1);
  const spk = (s: string) => ({ program: hex.decode(s).slice(2), version: BigInt(1) });
  return {
    amount: BigInt(p.amount),
    fee: BigInt(p.fee),
    merchantPk: xonly(p.merchantPk),
    buyerPk: xonly(p.buyerPk),
    arbiterPk: xonly(p.arbiterPk),
    merchantScript: spk(p.merchantScript),
    buyerRefundScript: spk(p.buyerRefundScript),
    feeScript: spk(p.feeScript),
    claimAt: BigInt(p.claimAt),
    arbitrateBy: BigInt(p.arbitrateBy),
    renewalWindow: BigInt(p.renewalWindow),
    maxRenewFee: BigInt(p.maxRenewFee),
    paymentRef: hex.decode(p.paymentRef),
  };
}

// The reference: what the SDK itself gives for `info`, through a client reading it from a stub
// provider (no network). `info` is a full operator info, not deriveContract's reduced one.
async function reference(params: PaymentParams, info: OperatorInfo) {
  const client = await Arkade.connect({
    arkade: { getInfo: async () => info },
    network: networks[info.network as keyof typeof networks],
  });
  const open = arkade.programFromArtifact(openArtifact as never, {
    contracts: [disputedArtifact as never],
  });
  const disputed = arkade.programFromArtifact(disputedArtifact as never);
  const args = handArgs(params);
  return { open: client.contract(open, args), disputed: client.contract(disputed, args) };
}

// Operator info with only what the fixtures' operator names; the rest is the real info's.
const fixtureInfo = (operator: { signerPubkey: string; exitDelay: number }) =>
  ({
    ...REAL_INFO,
    signerPubkey: operator.signerPubkey,
    unilateralExitDelay: BigInt(operator.exitDelay),
    deprecatedSigners: [],
  }) as OperatorInfo;

describe("deriveContract", () => {
  it("gives exactly the address and script the SDK client derives", async () => {
    const derived = await deriveContract(PAYMENT_PARAMS, OPERATOR);
    const sdk = await reference(PAYMENT_PARAMS, fixtureInfo(OPERATOR));
    expect(derived.address).toBe(sdk.open.address);
    expect(derived.script).toBe(hex.encode(sdk.open.pkScript));
    expect(derived.disputeAddress).toBe(sdk.disputed.address);
    expect(derived.disputeScript).toBe(hex.encode(sdk.disputed.pkScript));
    expect(derived.address.startsWith("tark1")).toBe(true);
    expect(derived.script).toMatch(/^5120[0-9a-f]{64}$/);
    expect(derived.disputeAddress).not.toBe(derived.address);
  });

  it("matches the SDK given the real operator info, whose extra fields do not matter", async () => {
    const derived = await deriveContract(PAYMENT_PARAMS, REAL_OPERATOR);
    const sdk = await reference(PAYMENT_PARAMS, REAL_INFO);
    expect(derived.address).toBe(sdk.open.address);
    expect(derived.script).toBe(hex.encode(sdk.open.pkScript));
    expect(derived.disputeAddress).toBe(sdk.disputed.address);
    expect(derived.disputeScript).toBe(hex.encode(sdk.disputed.pkScript));
  });

  it("pins the vectors, guarding against SDK or artifact drift", async () => {
    // Computed once through Arkade.connect + client.contract with hand-built arguments.
    expect(await deriveContract(PAYMENT_PARAMS, OPERATOR)).toMatchObject({
      address:
        "tark1qpttx29npj9ltqu7yszcw3u8jsytmvmzg8wfctnuvx065y4jjgykwkzayvsxcr6cpvp53cnsut7zrwvhqdsxf63s6tlzwjuxnactdm6jxrfu45",
      script: "5120585d23206c0f580b0348e270e2fc21b997036064ea30d2fe274b869f70b6ef52",
      disputeAddress:
        "tark1qpttx29npj9ltqu7yszcw3u8jsytmvmzg8wfctnuvx065y4jjgykw0qgp9algnjnhzszhquuws404g9su4767rre42njjmcys5574wchhf30sq",
      disputeScript: "51203c08097bf44e53b8a02b839c742afaa0b0e57daf0c79aaa7296f048529eabb17",
    });
    expect(await deriveContract(PAYMENT_PARAMS, REAL_OPERATOR)).toMatchObject({
      address:
        "tark1qqcpq7yq3e8hhsx6ml3fud93m7827qggaurtzu3zwsr4a0qs0gf8520qrxgtzffu47jn37k0a82d9pxwt8v0pm6l6dsrehvcngrq7lqvc8zw35",
      script: "512029e01990b1253cafa538facfe9d4d284ce59d8f0ef5fd3603cdd989a060f7c0c",
      disputeAddress:
        "tark1qqcpq7yq3e8hhsx6ml3fud93m7827qggaurtzu3zwsr4a0qs0gf855adst0thy3y29se2tezcvdg9dcgep0u4ltjg8nq547mhudghqtf57268w",
      disputeScript: "512053ad82debb92245161952f22c31a82b708c85fcafd7241e60a57dbbf1a8b8169",
    });
  });

  it("is deterministic", async () => {
    expect(await deriveContract(PAYMENT_PARAMS, OPERATOR)).toEqual(
      await deriveContract(PAYMENT_PARAMS, OPERATOR)
    );
  });

  it("changes the address when any single field changes", async () => {
    const base = (await deriveContract(PAYMENT_PARAMS, OPERATOR)).address;
    const other = (seed: string) => seed.slice(0, -2) + (seed.endsWith("00") ? "01" : "00");
    const patches: Partial<PaymentParams>[] = [
      { amount: PAYMENT_PARAMS.amount + 1 },
      { fee: PAYMENT_PARAMS.fee + 1 },
      { merchantPk: PAYMENT_PARAMS.buyerPk },
      { buyerPk: PAYMENT_PARAMS.merchantPk },
      { arbiterPk: PAYMENT_PARAMS.merchantPk },
      { merchantScript: PAYMENT_PARAMS.feeScript },
      { buyerRefundScript: PAYMENT_PARAMS.feeScript },
      { feeScript: PAYMENT_PARAMS.merchantScript },
      { claimAt: PAYMENT_PARAMS.claimAt + 1 },
      { arbitrateBy: PAYMENT_PARAMS.arbitrateBy + 1 },
      { renewalWindow: PAYMENT_PARAMS.renewalWindow + 1 },
      { maxRenewFee: PAYMENT_PARAMS.maxRenewFee + 1 },
      { paymentRef: other(PAYMENT_PARAMS.paymentRef) },
    ];
    expect(patches).toHaveLength(Object.keys(PAYMENT_PARAMS).length);
    for (const patch of patches) {
      const { address } = await deriveContract({ ...PAYMENT_PARAMS, ...patch }, OPERATOR);
      expect(address, JSON.stringify(Object.keys(patch))).not.toBe(base);
    }
  });

  it("depends on the operator key and exit delay", async () => {
    const base = await deriveContract(PAYMENT_PARAMS, OPERATOR);
    const otherSigner = { ...OPERATOR, signerPubkey: PAYMENT_PARAMS.buyerPk };
    const otherDelay = { ...OPERATOR, exitDelay: 4096 };
    expect((await deriveContract(PAYMENT_PARAMS, otherSigner)).address).not.toBe(base.address);
    expect((await deriveContract(PAYMENT_PARAMS, otherDelay)).address).not.toBe(base.address);
  });

  it("matches the SDK for another operator too", async () => {
    const operator = {
      ...OPERATOR,
      signerPubkey: PAYMENT_PARAMS.arbiterPk,
      emulatorPubkey: PAYMENT_PARAMS.arbiterPk,
      exitDelay: 4096,
    };
    const derived = await deriveContract(PAYMENT_PARAMS, operator);
    const sdk = await reference(PAYMENT_PARAMS, fixtureInfo(operator));
    expect(derived.address).toBe(sdk.open.address);
  });

  it("refuses parameters that are not well formed", async () => {
    await expect(deriveContract({ ...PAYMENT_PARAMS, buyerPk: "zz" }, OPERATOR)).rejects.toThrow(
      /buyerPk/
    );
  });
});
