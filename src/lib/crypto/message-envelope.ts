/**
 * The dispute chat's multi-recipient message envelope, format v2 (docs/crypto/chat.md#envelope).
 * Isomorphic (browser + Node), NO server-only import.
 *
 * One fresh ephemeral key E and one random content key (CEK) per message:
 *
 *   ctx        = SHA-256( LP(tag) LP(paymentId) LP(prevHash) LP(sender) LP(E) LP(R1) LP(R2) … )
 *   commitment = HKDF-SHA256(ikm = CEK, salt = ctx, info = tag/commit)
 *   contentKey = HKDF-SHA256(ikm = CEK, salt = ctx, info = tag/content)
 *   ciphertext = AES-256-GCM(contentKey, text,  aad = ctx ‖ commitment)
 *   wrapKey_R  = HKDF-SHA256(ikm = x(e·R), salt = ctx, info = tag/wrap ‖ R)
 *   wrapped_R  = AES-256-GCM(wrapKey_R, CEK,    aad = ctx ‖ commitment ‖ R)
 *
 * LP(x) is x prefixed by its length (u32, big endian); points are 33-byte compressed; the
 * recipients are sorted bytewise. AES-GCM does not commit to its key, so `commitment` does: it is
 * part of the signed body, and a recipient whose unwrapped CEK does not open it refuses the message.
 * With one commitment and one ciphertext per signed body, no two recipients can read different texts.
 *
 * The envelope does NOT authenticate its sender (the ephemeral key is anonymous): authorship is the
 * Schnorr signature over the body, so open only bodies `verifyChatMessages` accepted.
 */
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { base64 } from "@scure/base";

/** Version of the envelope: the `v` of the signed body and the prefix of every sealed value. */
export const ENVELOPE_VERSION = 2;

const TAG = "antigone-pay:chat-envelope:v2";
const SEALED_PREFIX = `v${ENVELOPE_VERSION}`;
const IV_BYTES = 12;
const KEY_BYTES = 32;

// Web Crypto is global in modern Node (>=20) and browsers.
const subtle = globalThis.crypto.subtle;

/** What an envelope is bound to: it opens only in the same place, from the same sender. */
export type EnvelopeContext = {
  /** The chat: there is exactly one per payment, so its payment id names it. */
  paymentId: string;
  /** Position: the hash of the previous message's signed action (the genesis for the first). */
  prevHash: string;
  /** Sender, 33-byte compressed hex. */
  senderPubkey: string;
};

export type WrappedKey = { recipientPubkey: string; wrappedCek: string };

export type Envelope = {
  /** E, 33-byte compressed hex; used for this message only. */
  ephemeralPubkey: string;
  /** Key commitment, 32-byte hex. */
  commitment: string;
  /** `v2:<iv>:<ciphertext+tag>`, base64. */
  ciphertext: string;
  /** The CEK wrapped for each recipient, same sealed form. */
  keys: WrappedKey[];
};

export type EnvelopeErrorCode =
  /** No key is wrapped for this reader. */
  | "not-addressed"
  /** The reader's wrapped key does not open: made for another key, context or position. */
  | "unwrap-failed"
  /** The reader was handed another content key than the one the message commits to. */
  | "commitment-mismatch"
  /** The content does not open under the committed key. */
  | "content-failed";

export class EnvelopeError extends Error {
  constructor(readonly code: EnvelopeErrorCode) {
    super(`Cannot open the message envelope: ${code}`);
    this.name = "EnvelopeError";
  }
}

// Copy into a standalone ArrayBuffer so the value satisfies BufferSource (Web Crypto rejects
// the `ArrayBufferLike`-typed views that @noble returns under strict DOM libs).
function ab(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

const randomBytes = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n));

function lengthPrefixed(bytes: Uint8Array): Uint8Array {
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, bytes.length);
  return concatBytes(length, bytes);
}

/** `ctx`: the hash every key and every AAD of one envelope is bound to. */
function contextHash(
  context: EnvelopeContext,
  ephemeralPubkey: string,
  recipientPubkeys: readonly string[]
): Uint8Array {
  // Equal-length lowercase hex sorts exactly like the bytes it encodes.
  const recipients = recipientPubkeys.map((k) => k.toLowerCase()).sort();
  return sha256(
    concatBytes(
      ...[
        utf8ToBytes(TAG),
        utf8ToBytes(context.paymentId),
        hexToBytes(context.prevHash),
        hexToBytes(context.senderPubkey),
        hexToBytes(ephemeralPubkey),
        ...recipients.map((k) => hexToBytes(k)),
      ].map(lengthPrefixed)
    )
  );
}

const derive = (ikm: Uint8Array, ctx: Uint8Array, label: string, extra = new Uint8Array(0)) =>
  hkdf(sha256, ikm, ctx, concatBytes(utf8ToBytes(`${TAG}/${label}`), extra), KEY_BYTES);

const commit = (cek: Uint8Array, ctx: Uint8Array) => derive(cek, ctx, "commit");

/** The key that wraps the CEK for `recipient`, from either side of the ECDH. */
function wrapKey(privateKey: Uint8Array, point: string, recipient: string, ctx: Uint8Array) {
  // `getSharedSecret` rejects a point that is not on the curve; the curve has cofactor 1.
  const x = secp256k1.getSharedSecret(privateKey, hexToBytes(point)).slice(1);
  return derive(x, ctx, "wrap", hexToBytes(recipient));
}

async function aesKey(raw: Uint8Array, use: "encrypt" | "decrypt"): Promise<CryptoKey> {
  return subtle.importKey("raw", ab(raw), { name: "AES-GCM" }, false, [use]);
}

async function seal(key: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Promise<string> {
  const iv = randomBytes(IV_BYTES);
  const sealed = await subtle.encrypt(
    { name: "AES-GCM", iv: ab(iv), additionalData: ab(aad) },
    await aesKey(key, "encrypt"),
    ab(plaintext)
  );
  return `${SEALED_PREFIX}:${base64.encode(iv)}:${base64.encode(new Uint8Array(sealed))}`;
}

/** Throws on another format or version, a wrong key, or a different AAD. */
async function open(key: Uint8Array, sealed: string, aad: Uint8Array): Promise<Uint8Array> {
  const [version, iv, ciphertext, ...rest] = sealed.split(":");
  if (version !== SEALED_PREFIX || !iv || !ciphertext || rest.length > 0) {
    throw new Error("Unrecognized sealed format");
  }
  const ivBytes = base64.decode(iv);
  if (ivBytes.length !== IV_BYTES) throw new Error("Unrecognized sealed format");
  const plaintext = await subtle.decrypt(
    { name: "AES-GCM", iv: ab(ivBytes), additionalData: ab(aad) },
    await aesKey(key, "decrypt"),
    ab(base64.decode(ciphertext))
  );
  return new Uint8Array(plaintext);
}

/** Encrypt `plaintext` once and wrap its key for each recipient. */
export async function sealEnvelope(params: {
  context: EnvelopeContext;
  recipientPubkeys: readonly string[];
  plaintext: string;
}): Promise<Envelope> {
  const { context, recipientPubkeys, plaintext } = params;
  const ephemeral = secp256k1.utils.randomSecretKey();
  const ephemeralPubkey = bytesToHex(secp256k1.getPublicKey(ephemeral, true));
  const ctx = contextHash(context, ephemeralPubkey, recipientPubkeys);
  const cek = randomBytes(KEY_BYTES);
  const commitment = commit(cek, ctx);
  const aad = concatBytes(ctx, commitment);

  const ciphertext = await seal(derive(cek, ctx, "content"), utf8ToBytes(plaintext), aad);
  const keys: WrappedKey[] = [];
  for (const recipientPubkey of recipientPubkeys) {
    const key = wrapKey(ephemeral, recipientPubkey, recipientPubkey, ctx);
    keys.push({
      recipientPubkey,
      wrappedCek: await seal(key, cek, concatBytes(aad, hexToBytes(recipientPubkey))),
    });
  }
  return { ephemeralPubkey, commitment: bytesToHex(commitment), ciphertext, keys };
}

/**
 * Open an envelope with the key of one of its recipients. Throws {@link EnvelopeError}; its code
 * says who is at fault: after the body's signature verified, every failure is the sender's doing.
 */
export async function openEnvelope(params: {
  context: EnvelopeContext;
  envelope: Envelope;
  recipientPrivateKey: string;
}): Promise<string> {
  const { context, envelope } = params;
  const privateKey = hexToBytes(params.recipientPrivateKey);
  const own = bytesToHex(secp256k1.getPublicKey(privateKey, true));
  const mine = envelope.keys.find((k) => k.recipientPubkey.toLowerCase() === own);
  if (!mine) throw new EnvelopeError("not-addressed");

  const ctx = contextHash(
    context,
    envelope.ephemeralPubkey,
    envelope.keys.map((k) => k.recipientPubkey)
  );
  const aad = concatBytes(ctx, hexToBytes(envelope.commitment));

  let cek: Uint8Array;
  try {
    const key = wrapKey(privateKey, envelope.ephemeralPubkey, own, ctx);
    cek = await open(key, mine.wrappedCek, concatBytes(aad, hexToBytes(own)));
  } catch {
    throw new EnvelopeError("unwrap-failed");
  }
  if (cek.length !== KEY_BYTES || bytesToHex(commit(cek, ctx)) !== envelope.commitment) {
    throw new EnvelopeError("commitment-mismatch");
  }
  try {
    const plaintext = await open(derive(cek, ctx, "content"), envelope.ciphertext, aad);
    return new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
  } catch {
    throw new EnvelopeError("content-failed");
  }
}
