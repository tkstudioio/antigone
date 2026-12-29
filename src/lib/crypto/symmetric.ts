// NOTE: intentionally NOT `import "server-only"`: this module uses node:crypto + process.env, so it
// cannot run in a browser bundle anyway, and tsx-run scripts would throw on the marker.
//
// Server-side AES-256-GCM for what is encrypted at rest: webhook secrets, and the columns listed in
// `src/db/sealed-columns.ts`. It protects stored data only: it can never move funds. Two properties
// beyond plain encryption (docs/data.md#encryption-at-rest):
//  - every ciphertext is BOUND TO ITS PLACE (row and field) through the GCM additional data, so one
//    copied into another merchant's row does not decrypt there;
//  - it names the key it was made with, so `AT_REST_KEY` can be rotated: new values use the current
//    key, old ones are read with the keys listed in `AT_REST_KEY_PREVIOUS`.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

type AtRestKey = { id: Buffer; key: Buffer };

const KEY_ID_LEN = 8;

function parseKey(b64: string, name: string): AtRestKey {
  const key = Buffer.from(b64.trim(), "base64");
  if (key.length !== 32) throw new Error(`${name} must decode to exactly 32 bytes (256-bit).`);
  // Derived, so nobody has to name keys; one-way, so it says nothing about the key.
  const id = createHash("sha256").update("antigone-pay:at-rest-key-id").update(key).digest();
  return { id: id.subarray(0, KEY_ID_LEN), key };
}

/** The current key first, then the previous ones. Read per call, so tests and scripts can set it. */
function keyring(): [AtRestKey, ...AtRestKey[]] {
  const current = process.env.AT_REST_KEY;
  if (!current) {
    throw new Error("AT_REST_KEY is required (32-byte base64) to encrypt secrets at rest.");
  }
  const previous = (process.env.AT_REST_KEY_PREVIOUS ?? "").split(",").filter((k) => k.trim());
  return [
    parseKey(current, "AT_REST_KEY"),
    ...previous.map((k) => parseKey(k, "Each key of AT_REST_KEY_PREVIOUS")),
  ];
}

/** Throws when the keyring cannot be used: called at server start, not at the first request. */
export function assertAtRestKeyring(): void {
  keyring();
}

/** Where a secret is stored: part of its authentication, so it opens nowhere else. */
export type SecretContext = readonly [table: string, ...ownerAndRow: string[], field: string];

/** The context of `merchant.webhook_secret_enc` of this merchant. */
export const webhookSecretContext = (merchantPubkey: string): SecretContext => [
  "merchant",
  merchantPubkey,
  "webhook_secret_enc",
];

// v2: [0x02][8-byte key id][12-byte iv][16-byte tag][ciphertext], bound to its context.
// v1 (legacy): [0x01][12-byte iv][16-byte tag][ciphertext], no key id and bound to nothing.
const V1 = 0x01;
const V2 = 0x02;
const IV_LEN = 12;
const TAG_LEN = 16;

const additionalData = (keyId: Buffer, context: SecretContext) =>
  Buffer.from(JSON.stringify(["antigone-pay:at-rest", V2, keyId.toString("hex"), ...context]));

function open(key: Buffer, sealed: Buffer, aad?: Buffer): string {
  const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, IV_LEN), {
    authTagLength: TAG_LEN,
  });
  if (aad) decipher.setAAD(aad);
  decipher.setAuthTag(sealed.subarray(IV_LEN, IV_LEN + TAG_LEN));
  const text = [decipher.update(sealed.subarray(IV_LEN + TAG_LEN)), decipher.final()];
  return Buffer.concat(text).toString("utf8");
}

/** Encrypt a string with the current key, bound to `context`; base64, for a text column. */
export function encryptString(plaintext: string, context: SecretContext): string {
  const [{ id, key }] = keyring();
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_LEN });
  cipher.setAAD(additionalData(id, context));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([V2]), id, iv, cipher.getAuthTag(), ct]).toString("base64");
}

/**
 * Inverse of {@link encryptString}. Throws for another context, an unknown key, or a malformed or
 * changed value. A v1 value is refused unless `allowV1` (default: `AT_REST_ALLOW_V1=true`, meant only
 * for the time between a deploy and `pnpm secrets:reencrypt`): nothing says which row it belongs to.
 */
export function decryptString(
  encoded: string,
  context: SecretContext,
  { allowV1 = process.env.AT_REST_ALLOW_V1 === "true" }: { allowV1?: boolean } = {}
): string {
  const blob = Buffer.from(encoded, "base64");
  const keys = keyring();
  if (blob[0] === V2 && blob.length >= 1 + KEY_ID_LEN + IV_LEN + TAG_LEN) {
    const id = blob.subarray(1, 1 + KEY_ID_LEN);
    const match = keys.find((k) => k.id.equals(id));
    if (!match) throw new Error("Encrypted with a key that is not in the at-rest keyring");
    return open(match.key, blob.subarray(1 + KEY_ID_LEN), additionalData(id, context));
  }
  if (blob[0] === V1 && blob.length >= 1 + IV_LEN + TAG_LEN) {
    if (!allowV1) throw new Error("Legacy v1 secret: run `pnpm secrets:reencrypt`");
    for (const { key } of keys) {
      try {
        return open(key, blob.subarray(1));
      } catch {
        // v1 names no key: try the next one.
      }
    }
    throw new Error("Legacy v1 secret: no key of the at-rest keyring opens it");
  }
  throw new Error("Not an encrypted value");
}

/** What a stored value still needs: `current` (nothing), `old-key`, or `v1` (the legacy format). */
export function storedFormat(encoded: string): "current" | "old-key" | "v1" {
  const blob = Buffer.from(encoded, "base64");
  if (blob[0] === V1) return "v1";
  const [{ id }] = keyring();
  return blob[0] === V2 && blob.subarray(1, 1 + KEY_ID_LEN).equals(id) ? "current" : "old-key";
}

// --- Sealed columns ---------------------------------------------------------------------------------

/** Marks an encrypted column value, so a plaintext one is never mistaken for it. */
const SEALED_PREFIX = "enc:";

/** A stored value that cannot be read. Names the place, never the value: for the log, not for a client. */
export class AtRestError extends Error {
  constructor(
    problem: string,
    context: SecretContext,
    /** Encrypted with a key this server does not have: its own configuration, more likely than a change. */
    readonly missingKey = false
  ) {
    super(`${context[0]}.${context.at(-1)} of row ${context.at(-2)}: ${problem}`);
    this.name = "AtRestError";
  }
}

/** What a display read shows where a value does not open (`lenientDb`). */
export const UNREADABLE = "[unreadable]";

/** Lone surrogates have no UTF-8 form: they would come back from the database as something else. */
export const wellFormed = (text: string) => text.replace(/\p{Surrogate}/gu, "\uFFFD");

export const isSealed = (stored: string) => stored.startsWith(SEALED_PREFIX);

/** Whether rows from before the sealed columns are still accepted (`AT_REST_ALLOW_PLAINTEXT`). */
export const plaintextAllowed = () => process.env.AT_REST_ALLOW_PLAINTEXT === "true";

/** Encrypt a column value, bound to its place. */
export const sealValue = (plaintext: string, context: SecretContext) =>
  SEALED_PREFIX + encryptString(plaintext, context);

/**
 * Inverse of {@link sealValue}. A plaintext value is refused, or whoever can write to the database could
 * simply write one, unless `allowPlaintext` (default: `AT_REST_ALLOW_PLAINTEXT=true`, meant only for the
 * time between a deploy and `pnpm secrets:reencrypt --adopt-plaintext --apply`).
 */
export function openValue(
  stored: string,
  context: SecretContext,
  { allowPlaintext = plaintextAllowed() }: { allowPlaintext?: boolean } = {}
): string {
  if (!isSealed(stored)) {
    if (allowPlaintext) return stored;
    throw new AtRestError("plaintext where only encrypted values are accepted", context);
  }
  try {
    return decryptString(stored.slice(SEALED_PREFIX.length), context, { allowV1: false });
  } catch {
    // Without the cause: nothing derived from the value may reach a log.
    const missingKey = !hasKnownKey(stored);
    throw new AtRestError(
      missingKey
        ? "encrypted with a key that is not in the keyring"
        : "changed or moved: does not open",
      context,
      missingKey
    );
  }
}

/** Whether a sealed value was made with the current key. */
/** Whether a sealed value names a key of the keyring: false for a server running with the wrong key. */
export function hasKnownKey(stored: string): boolean {
  const id = Buffer.from(stored.slice(SEALED_PREFIX.length), "base64").subarray(1, 1 + KEY_ID_LEN);
  return keyring().some((key) => key.id.equals(id));
}

export const isCurrentSeal = (stored: string) =>
  isSealed(stored) && storedFormat(stored.slice(SEALED_PREFIX.length)) === "current";

// --- Keyed digests ----------------------------------------------------------------------------------

/** What a digest is for: each purpose has its own key, derived from the at-rest key. */
type DigestPurpose =
  "payment-terms" | "payment-quote" | "payment-reference" | "payment-buyer" | "payment-access";

function digest({ id, key }: AtRestKey, purpose: DigestPurpose, text: string): string {
  const own = createHmac("sha256", key).update(`antigone-pay:${purpose}:v1`).digest();
  return `${id.toString("hex")}:${createHmac("sha256", own).update(text, "utf8").digest("hex")}`;
}

/** `<key id>:<HMAC-SHA256>` of `text` with the current key. */
export const keyedDigest = (purpose: DigestPurpose, text: string) =>
  digest(keyring()[0], purpose, text);

/** The digest under every key of the keyring, the current one first: what a lookup must match. */
export const keyedDigests = (purpose: DigestPurpose, text: string) =>
  keyring().map((key) => digest(key, purpose, text));

/** Whether `stored` is the digest of `text` under a key of the keyring (constant time). */
export function matchesDigest(stored: string, purpose: DigestPurpose, text: string): boolean {
  const given = Buffer.from(stored);
  return keyedDigests(purpose, text).some((expected) => {
    const wanted = Buffer.from(expected);
    return wanted.length === given.length && timingSafeEqual(wanted, given);
  });
}
