import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes, randomBytes } from "@noble/hashes/utils.js";

const PAYMENT_ID = /^pay_[0-9a-f]{32}$/;
const COMPRESSED_KEY = /^0[23][0-9a-f]{64}$/;
const encoder = new TextEncoder();

/** `"pay_" + 32 hex chars`. */
export function newPaymentId(): string {
  return `pay_${bytesToHex(randomBytes(16))}`;
}

export function isPaymentId(value: string): boolean {
  return PAYMENT_ID.test(value);
}

/**
 * The contract's `paymentRef`, which makes its address this payment's own:
 * `sha256(merchantPk[33] ‖ utf8(paymentId) ‖ u16be(len(ref)) ‖ utf8(ref) ‖ nonce[32])`,
 * hex. The length prefix keeps the variable fields from sliding into each other.
 */
export function computePaymentRef(input: {
  merchantPk: string;
  paymentId: string;
  reference?: string;
  nonce: Uint8Array;
}): string {
  if (!COMPRESSED_KEY.test(input.merchantPk)) throw new Error("merchantPk must be 33-byte hex");
  if (input.nonce.length !== 32) throw new Error("nonce must be 32 bytes");
  const reference = encoder.encode(input.reference ?? "");
  if (reference.length > 0xffff) throw new Error("reference is longer than 65535 bytes");
  const length = new Uint8Array([reference.length >> 8, reference.length & 0xff]);
  return bytesToHex(
    sha256(
      concatBytes(
        hexToBytes(input.merchantPk),
        encoder.encode(input.paymentId),
        length,
        reference,
        input.nonce
      )
    )
  );
}
