import { ArkAddress } from "@arkade-os/sdk";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { describe, expect, it } from "vitest";
import { addressToScript, arkadeAddressForPubkey } from "@/lib/ark/address";
import type { OperatorInfo } from "@/lib/ark/operator";
import { OPERATOR } from "@/lib/contract/fixtures";
import type { PaymentParams } from "@/lib/contract/params";
import { testKey } from "@/test/sign-request";
import { refundsToBuyerKey, walletAddressForKey } from "./refund-wallet";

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

describe("walletAddressForKey", () => {
  it("matches a fixed vector computed once with the SDK's DefaultVtxo.Script", () => {
    // Key 0x07 x 32 on the test operator (exit delay 2048 s), computed independently of this code.
    expect(
      walletAddressForKey(
        "02989c0b76cb563971fdc9bef31ec06c3560f3249d6ee9e5d83c57625596e05f6f",
        operator
      )
    ).toBe(
      "tark1qpttx29npj9ltqu7yszcw3u8jsytmvmzg8wfctnuvx065y4jjgykwrkuwlc4mlng3pdcuf2r6yu253rymjnj6gq6rq6alf8p8y6wc6k36c8y4x"
    );
  });
});
