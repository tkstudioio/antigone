"use client";

import type { EncryptedVault } from "@/types/account";

/**
 * Encryption of the mnemonic at rest.
 *
 * The passphrase chosen by the user plays two roles:
 *  - BIP39 passphrase (the "13th word", part of the key derivation);
 *  - the secret from which we derive, via PBKDF2, the AES-GCM key that encrypts the mnemonic
 *    before it is stored in localStorage.
 *
 * The passphrase is never persisted: it is needed again to decrypt and re-derive.
 */

const PBKDF2_ITERATIONS = 600_000;
/**
 * Accepted range of a stored count. The floor is the lowest this app has ever written: raising
 * `PBKDF2_ITERATIONS` must not move it, or older vaults stop opening. Above the ceiling a tampered
 * count would only freeze the tab.
 */
const MIN_ITERATIONS = 600_000;
const MAX_ITERATIONS = 10_000_000;
const PBKDF2_HASH = "SHA-256";
const SALT_BYTES = 16;
const IV_BYTES = 12;
const AES_KEY_BITS = 256;

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Encodes a string as UTF-8 into a Uint8Array guaranteed to be ArrayBuffer-backed. */
function encodeUtf8(value: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new TextEncoder().encode(value));
}

/** Derives an AES-GCM key from the passphrase via PBKDF2. */
async function deriveAesKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number
): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey("raw", encodeUtf8(passphrase), "PBKDF2", false, [
    "deriveKey",
  ]);

  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: PBKDF2_HASH },
    baseKey,
    { name: "AES-GCM", length: AES_KEY_BITS },
    false,
    ["encrypt", "decrypt"]
  );
}

/** Encrypts the mnemonic with a key derived from the passphrase. */
export async function encryptMnemonic(
  mnemonic: string,
  passphrase: string
): Promise<EncryptedVault> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveAesKey(passphrase, salt, PBKDF2_ITERATIONS);

  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encodeUtf8(mnemonic)
  );

  return {
    ciphertext: toBase64(new Uint8Array(ciphertext)),
    iv: toBase64(iv),
    salt: toBase64(salt),
    iterations: PBKDF2_ITERATIONS,
  };
}

/**
 * Decrypts the mnemonic. The AES-GCM auth tag doubles as passphrase verification: a wrong
 * passphrase makes `decrypt` fail and we raise a readable error.
 */
export async function decryptMnemonic(vault: EncryptedVault, passphrase: string): Promise<string> {
  const { iterations } = vault;
  if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
    throw new Error(
      "The account saved on this device is damaged. Restore it from your seed phrase."
    );
  }
  const salt = fromBase64(vault.salt);
  const iv = fromBase64(vault.iv);
  const key = await deriveAesKey(passphrase, salt, iterations);

  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      key,
      fromBase64(vault.ciphertext)
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    throw new Error("Wrong passphrase");
  }
}
