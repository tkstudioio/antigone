import { Arkade, CSVMultisigTapscript, arkade, networks, type OperatorInfo } from "@arkade-os/sdk";
import { hex } from "@scure/base";
import { describe, expect, it } from "vitest";
import disputedArtifact from "../../../contracts/payment_disputed.artifact.json";
import openArtifact from "../../../contracts/payment.artifact.json";
import { deriveContract, toContractArgs } from "./derive";
import { OPERATOR, PAYMENT_PARAMS } from "./fixtures";
import type { PaymentParams } from "./params";

// The reference: what the SDK itself gives for the same operator, through a client that reads
// its info from a stub provider (no network).
async function reference(params: PaymentParams, operator = OPERATOR) {
  const signer = hex.decode(operator.signerPubkey).slice(1);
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
  const client = await Arkade.connect({
    arkade: { getInfo: async () => info },
    network: networks[operator.network],
  });
  const open = arkade.programFromArtifact(openArtifact as never, {
    contracts: [disputedArtifact as never],
  });
  const disputed = arkade.programFromArtifact(disputedArtifact as never);
  const args = toContractArgs(params);
  return { open: client.contract(open, args), disputed: client.contract(disputed, args) };
}

describe("deriveContract", () => {
  it("gives exactly the address and script the SDK client derives", async () => {
    const derived = await deriveContract(PAYMENT_PARAMS, OPERATOR);
    const sdk = await reference(PAYMENT_PARAMS);
    expect(derived.address).toBe(sdk.open.address);
    expect(derived.script).toBe(hex.encode(sdk.open.pkScript));
    expect(derived.disputeAddress).toBe(sdk.disputed.address);
    expect(derived.disputeScript).toBe(hex.encode(sdk.disputed.pkScript));
    expect(derived.address.startsWith("tark1")).toBe(true);
    expect(derived.script).toMatch(/^5120[0-9a-f]{64}$/);
    expect(derived.disputeAddress).not.toBe(derived.address);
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
    const operator = { ...OPERATOR, signerPubkey: PAYMENT_PARAMS.arbiterPk, exitDelay: 4096 };
    const derived = await deriveContract(PAYMENT_PARAMS, {
      ...operator,
      emulatorPubkey: operator.signerPubkey,
    });
    const sdk = await reference(PAYMENT_PARAMS, {
      ...operator,
      emulatorPubkey: operator.signerPubkey,
    });
    expect(derived.address).toBe(sdk.open.address);
  });

  it("refuses parameters that are not well formed", async () => {
    await expect(deriveContract({ ...PAYMENT_PARAMS, buyerPk: "zz" }, OPERATOR)).rejects.toThrow(
      /buyerPk/
    );
  });
});
