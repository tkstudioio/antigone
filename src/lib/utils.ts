import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { HDKey } from "@scure/bip32";
import {
  generateMnemonic as _generateMnemonic,
  mnemonicToSeedSync,
  validateMnemonic as _validateMnemonic,
} from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { hex } from "@scure/base";

const DERIVATION_PATH = "m/84'/0'/0'/0/0";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Formats an integer satoshi amount as "1,234 sats". */
export function formatPrice(sats: number): string {
  return `${Intl.NumberFormat("en-US").format(sats)} sats`;
}

/** {@link formatPrice}, or a dash where there are no sats yet (a payment priced in a currency). */
export const formatSats = (sats: number | null): string =>
  sats === null ? "—" : formatPrice(sats);

/**
 * Integer sats as an exact BTC decimal string (`100000` → `"0.001"`), for BIP21 `amount=` only.
 * Integer arithmetic throughout: no float ever touches the amount.
 */
export function satsToBtc(sats: number): string {
  if (!Number.isSafeInteger(sats) || sats < 0) throw new RangeError(`invalid sats ${sats}`);
  const value = BigInt(sats);
  const unit = BigInt(100_000_000);
  const whole = (value / unit).toString();
  const fraction = (value % unit).toString().padStart(8, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

export function toXOnly(pubkey: Uint8Array): Uint8Array {
  return pubkey.length === 33 ? pubkey.slice(1) : pubkey;
}

/** BIP84 key at `m/84'/0'/0'/0/0` from mnemonic + passphrase (the 13th word); returns hex. */
export function mnemonicToPrivateKey(mnemonic: string, passphrase?: string): string {
  const child = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic, passphrase)).derive(
    DERIVATION_PATH
  );
  if (!child.privateKey) throw new Error("Failed to derive private key");
  return bytesToHex(child.privateKey);
}

export function validateMnemonic(mnemonic: string): boolean {
  return _validateMnemonic(mnemonic, wordlist);
}

/** Compressed (33-byte) secp256k1 pubkey, hex. */
export function derivePubkey(privateKey: string): string {
  return bytesToHex(secp256k1.getPublicKey(hex.decode(privateKey), true));
}

/** New random BIP39 mnemonic (12 words by default). */
export function generateMnemonic(wordCount: 12 | 24 = 12): string {
  return _generateMnemonic(wordlist, wordCount === 12 ? 128 : 256);
}
