"use client";

import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";

/** Schnorr signature of a message with the unlocked private key (hex) held in memory. */
export function signMessage(message: string, privateKeyHex: string) {
  return hex.encode(schnorr.sign(new TextEncoder().encode(message), hex.decode(privateKeyHex)));
}
