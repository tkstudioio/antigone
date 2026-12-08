// Test helpers shared by the contract tests: deterministic keys and a valid parameter set.
import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { PaymentParams } from "./params";

function compressed(seedByte: number): string {
  return bytesToHex(secp256k1.getPublicKey(new Uint8Array(32).fill(seedByte), true));
}

function pkScript(seedByte: number): string {
  return "5120" + bytesToHex(schnorr.getPublicKey(new Uint8Array(32).fill(seedByte)));
}

export const PAYMENT_PARAMS: PaymentParams = {
  amount: 100_000,
  fee: 1000,
  merchantPk: compressed(1),
  buyerPk: compressed(2),
  arbiterPk: compressed(3),
  merchantScript: pkScript(4),
  buyerRefundScript: pkScript(5),
  feeScript: pkScript(6),
  claimAt: 1_800_000_000,
  arbitrateBy: 1_800_259_200,
  renewalWindow: 86_400,
  maxRenewFee: 200,
  paymentRef: "ca0a634fddd6a66ec24820c3ee833f7b8955828fef5f1cd6f8aa98bb8dd35c59",
};

/** Mutinynet numbers (docs/contract/spike-findings.md). */
export const LIMITS = { dust: 330, batchLifetimeSec: 7 * 86_400 };

export const OPERATOR = {
  signerPubkey: compressed(9),
  emulatorPubkey: compressed(9),
  exitDelay: 2048,
  network: "mutinynet" as const,
};
