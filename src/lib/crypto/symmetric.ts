// NOTE: intentionally NOT `import "server-only"`: this module uses node:crypto + process.env, so it
// cannot run in a browser bundle anyway, and tsx-run scripts would throw on the marker.
//
// Server-side AES-256-GCM for secrets at rest (webhook secrets, API-key material). The key comes
// from `AT_REST_KEY`. It protects stored secrets only: it can never move funds.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

let cachedKey: Buffer | null = null;

function getKey(): Buffer {
  if (cachedKey) return cachedKey;
  const b64 = process.env.AT_REST_KEY;
  if (!b64) {
    throw new Error("AT_REST_KEY is required (32-byte base64) to encrypt secrets at rest.");
  }
  const key = Buffer.from(b64, "base64");
  if (key.length !== 32) {
    throw new Error("AT_REST_KEY must decode to exactly 32 bytes (256-bit).");
  }
  cachedKey = key;
  return key;
}

// Layout: [1-byte version][12-byte iv][16-byte tag][ciphertext].
const VERSION = 0x01;
const HEADER_LEN = 29;

/** Encrypt bytes into the versioned binary container. */
export function encryptBytes(plaintext: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getKey(), iv);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), ct]);
}

/** Decrypt a container produced by {@link encryptBytes}. Throws if malformed or tampered with. */
export function decryptBytes(blob: Buffer): Buffer {
  if (blob.length < HEADER_LEN || blob[0] !== VERSION) {
    throw new Error("Not an encrypted blob");
  }
  const decipher = createDecipheriv("aes-256-gcm", getKey(), blob.subarray(1, 13));
  decipher.setAuthTag(blob.subarray(13, 29));
  return Buffer.concat([decipher.update(blob.subarray(29)), decipher.final()]);
}

/** Encrypt a string to base64 (for a text column). */
export function encryptString(plaintext: string): string {
  return encryptBytes(Buffer.from(plaintext, "utf8")).toString("base64");
}

/** Inverse of {@link encryptString}. */
export function decryptString(encoded: string): string {
  return decryptBytes(Buffer.from(encoded, "base64")).toString("utf8");
}
