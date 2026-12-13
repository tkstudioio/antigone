import { ArkAddress } from "@arkade-os/sdk";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { describe, expect, it } from "vitest";
import { addressToScript, arkadeAddressForPubkey } from "@/lib/ark/address";
import type { OperatorInfo } from "@/lib/ark/operator";
import { OPERATOR } from "@/lib/contract/fixtures";
import type { PaymentParams } from "@/lib/contract/params";
import { testKey } from "@/test/sign-request";
import { refundsToBuyerKey } from "./refund-wallet";

const operator: OperatorInfo = { ...OPERATOR, dust: 330 };
const buyer = testKey();

const paramsWith = (buyerRefundScript: string) =>
  ({ buyerPk: buyer.pubkey, buyerRefundScript }) as PaymentParams;

describe("refundsToBuyerKey", () => {
  it("is true when the refund script is the buyer key's own wallet address", () => {
    const script = addressToScript(
      arkadeAddressForPubkey(
        buyer.pubkey,
        { signerPubkey: operator.signerPubkey, unilateralExitDelay: BigInt(operator.exitDelay) },
        operator.network
      )
    );
    expect(refundsToBuyerKey(paramsWith(script), operator)).toBe(true);
  });

  it("is false for any other address", () => {
    const other = new ArkAddress(
      hex.decode(operator.signerPubkey).slice(1),
      schnorr.getPublicKey(schnorr.utils.randomSecretKey()),
      "tark"
    ).encode();
    expect(refundsToBuyerKey(paramsWith(addressToScript(other)), operator)).toBe(false);
  });
});
