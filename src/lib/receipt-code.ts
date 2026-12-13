import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, randomBytes } from "@noble/hashes/utils.js";
import { mapHashToField } from "@noble/curves/abstract/modular.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { derivePubkey } from "./utils";

/** The buyer's receipt code: 16 random bytes. Never leaves the browser. */
export type ReceiptCode = Uint8Array;

const CHECK_DOMAIN = new TextEncoder().encode("antigone-pay:receipt-code");
const KEY_INFO = new TextEncoder().encode("antigone-pay:receipt-key:v1");
const CODE_BYTES = 16;

export function newReceiptCode(): ReceiptCode {
  return randomBytes(CODE_BYTES);
}

/** The storage form: 32 lowercase hex characters. */
export function codeHex(code: ReceiptCode): string {
  assertCode(code);
  return bytesToHex(code);
}

/** The inverse of `codeHex`: exactly 32 hex characters, else null. */
export function codeFromHex(hex: string): ReceiptCode | null {
  return /^[0-9a-fA-F]{32}$/.test(hex) ? hexToBytes(hex) : null;
}

function assertCode(code: ReceiptCode): void {
  if (code.length !== CODE_BYTES) throw new Error(`receipt code must be ${CODE_BYTES} bytes`);
}

/** First 2 bytes of sha256(domain || code), as 4 uppercase hex characters. */
function checkGroup(code: ReceiptCode): string {
  const data = new Uint8Array(CHECK_DOMAIN.length + code.length);
  data.set(CHECK_DOMAIN);
  data.set(code, CHECK_DOMAIN.length);
  return bytesToHex(sha256(data).slice(0, 2)).toUpperCase();
}

/** "XXXX-…-XXXX-CCCC": 8 groups of the code, then the check group. */
export function formatReceiptCode(code: ReceiptCode): string {
  const groups: string[] = codeHex(code).toUpperCase().match(/.{4}/g) ?? [];
  return [...groups, checkGroup(code)].join("-");
}

export type ParsedReceiptCode =
  { ok: true; code: ReceiptCode } | { ok: false; error: "format" | "typo" };

/** Lenient: case, spaces, newlines and dashes are ignored. */
export function parseReceiptCode(input: string): ParsedReceiptCode {
  const clean = input.replace(/[\s\-‐-―−]/g, "").toUpperCase();
  if (!/^[0-9A-F]{36}$/.test(clean)) return { ok: false, error: "format" };
  const code = hexToBytes(clean.slice(0, 32));
  if (checkGroup(code) !== clean.slice(32)) return { ok: false, error: "typo" };
  return { ok: true, code };
}

/** The buyer's key for one payment, derived from the code (hex; pubkey compressed). */
export function receiptKeyFromCode(
  code: ReceiptCode,
  paymentId: string
): { privateKey: string; pubkey: string } {
  assertCode(code);
  const okm = hkdf(sha256, code, new TextEncoder().encode(paymentId), KEY_INFO, 48);
  const privateKey = bytesToHex(mapHashToField(okm, secp256k1.Point.Fn.ORDER));
  return { privateKey, pubkey: derivePubkey(privateKey) };
}

/** The n-th group (1-based) of a formatted code; 9 is the check group. */
export function codeGroup(formatted: string, n: number): string {
  return formatted.split("-")[n - 1] ?? "";
}
