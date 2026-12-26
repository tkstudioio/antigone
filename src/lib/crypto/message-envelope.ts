/**
 * The dispute chat's multi-recipient message envelope, format v2 (docs/crypto/chat.md#envelope).
 * Isomorphic (browser + Node), NO server-only import.
 *
 * One random content key (CEK) per message; everything else except the content IV is derived from it:
 *
 *   base       = SHA-256( LP(TAG) LP(paymentId) LP(prevHash) LP(sender) LP(R1) LP(R2) … )
 *   e          = 1 + (HKDF-SHA256(ikm = CEK, salt = base, info = TAG/ephemeral, 48 bytes) mod (n − 1))
 *   E          = e·G
 *   ctx        = SHA-256( LP(TAG) LP(paymentId) LP(prevHash) LP(sender) LP(E) LP(R1) LP(R2) … )
 *   commitment = HKDF-SHA256(ikm = CEK, salt = ctx, info = TAG/commit)
 *   contentKey = HKDF-SHA256(ikm = CEK, salt = ctx, info = TAG/content)
 *   ciphertext = AES-256-GCM(contentKey, random iv, text, aad = ctx ‖ commitment)
 *   wrapKey_R  = HKDF-SHA256(ikm = x(e·R), salt = ctx, info = TAG/wrap ‖ R)
 *   wrapIv_R   = HKDF-SHA256(ikm = CEK, salt = ctx, info = TAG/wrap-iv ‖ R, 12 bytes)
 *   wrapped_R  = AES-256-GCM(wrapKey_R, wrapIv_R, CEK, aad = ctx ‖ commitment ‖ R)
 *
 * LP(x) is x prefixed by its length (u32, big endian); points are 33-byte compressed; n is the order
 * of secp256k1; the recipients are sorted bytewise.
 *
 * Because the CEK determines E, the commitment and every wrapped key, whoever opens the message
 * recomputes them all and refuses it if one differs: either every recipient can open it, to the same
 * text, or nobody is shown it. The security argument is in docs/crypto/chat.md#why-it-is-sound.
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
/** Bytes reduced to the ephemeral scalar: 128 bits above the order, so the bias is negligible. */
const SCALAR_SEED_BYTES = 48;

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
  /** E, 33-byte compressed hex; derived from the CEK, so used for this message only. */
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
  /** Another recipient's wrapped key (or E) is not what the content key gives: it cannot open it. */
  | "wraps-mismatch"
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

/**
 * `ctx`, the hash every key and every AAD of one envelope is bound to; with no ephemeral key,
 * `base`, which E itself is derived from (the two are used with different HKDF labels).
 */
function contextHash(
  context: EnvelopeContext,
  ephemeralPubkey: string | null,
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
        ...(ephemeralPubkey === null ? [] : [hexToBytes(ephemeralPubkey)]),
        ...recipients.map((k) => hexToBytes(k)),
      ].map(lengthPrefixed)
    )
  );
}

const NONE = new Uint8Array(0);
const derive = (
  ikm: Uint8Array,
  salt: Uint8Array,
  label: string,
  extra: Uint8Array = NONE,
  length = KEY_BYTES
) => hkdf(sha256, ikm, salt, concatBytes(utf8ToBytes(`${TAG}/${label}`), extra), length);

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

async function seal(
  key: Uint8Array,
  iv: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array
): Promise<string> {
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

/** Everything the CEK determines in an envelope: all of it but the content. */
async function expand(
  cek: Uint8Array,
  context: EnvelopeContext,
  recipientPubkeys: readonly string[]
) {
  const base = contextHash(context, null, recipientPubkeys);
  // `randomSecretKey(seed)` maps 48 bytes to 1 + (seed mod (n - 1)): never 0, bias below 2^-128.
  const ephemeral = secp256k1.utils.randomSecretKey(
    derive(cek, base, "ephemeral", NONE, SCALAR_SEED_BYTES)
  );
  const ephemeralPubkey = bytesToHex(secp256k1.getPublicKey(ephemeral, true));
  const ctx = contextHash(context, ephemeralPubkey, recipientPubkeys);
  const commitment = commit(cek, ctx);
  const aad = concatBytes(ctx, commitment);
  const keys = await Promise.all(
    recipientPubkeys.map(async (recipientPubkey): Promise<WrappedKey> => {
      const recipient = hexToBytes(recipientPubkey);
      const wrappedCek = await seal(
        wrapKey(ephemeral, recipientPubkey, recipientPubkey, ctx),
        derive(cek, ctx, "wrap-iv", recipient, IV_BYTES),
        cek,
        concatBytes(aad, recipient)
      );
      return { recipientPubkey, wrappedCek };
    })
  );
  return { ephemeralPubkey, commitment: bytesToHex(commitment), keys, ctx, aad };
}

/** Encrypt `plaintext` once and wrap its key for each recipient. */
export async function sealEnvelope(params: {
  context: EnvelopeContext;
  recipientPubkeys: readonly string[];
  plaintext: string;
}): Promise<Envelope> {
  const cek = randomBytes(KEY_BYTES);
  const { ephemeralPubkey, commitment, keys, ctx, aad } = await expand(
    cek,
    params.context,
    params.recipientPubkeys
  );
  const ciphertext = await seal(
    derive(cek, ctx, "content"),
    randomBytes(IV_BYTES),
    utf8ToBytes(params.plaintext),
    aad
  );
  return { ephemeralPubkey, commitment, ciphertext, keys };
}

/** Whether every part the CEK determines is exactly what an honest sender would have sent. */
async function isConsistent(cek: Uint8Array, context: EnvelopeContext, envelope: Envelope) {
  try {
    const honest = await expand(
      cek,
      context,
      envelope.keys.map((k) => k.recipientPubkey)
    );
    return (
      honest.ephemeralPubkey === envelope.ephemeralPubkey &&
      honest.keys.every((k, i) => k.wrappedCek === envelope.keys[i]!.wrappedCek)
    );
  } catch {
    return false;
  }
}

/**
 * Open an envelope with the key of one of its recipients. Throws {@link EnvelopeError}; its code
 * says what is wrong; after the body's signature verified, every failure is the sender's doing. It
 * opens for one recipient only if it opens for all of them.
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
  if (!(await isConsistent(cek, context, envelope))) throw new EnvelopeError("wraps-mismatch");
  try {
    const plaintext = await open(derive(cek, ctx, "content"), envelope.ciphertext, aad);
    return new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
  } catch {
    throw new EnvelopeError("content-failed");
  }
}
