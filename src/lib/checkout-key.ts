import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { codeFromHex, receiptKeyFromCode } from "@/lib/receipt-code";
import { derivePubkey } from "@/lib/utils";

/**
 * The buyer's checkout key (spec 5: a random secp256k1 key generated at checkout), kept in
 * `localStorage` under `pay:<paymentId>` as `{ keys: [...] }`, one entry per registration attempt.
 *
 * Every attempt uses a FRESH key and its entry records exactly what was sent with that key (refund
 * address, registration time) before the request leaves the browser, and is never rewritten. When
 * a response is lost and the buyer retries, the server's contract names the key of the attempt
 * that won, and `findCheckoutKey` returns that attempt's own values, so verification compares
 * against what was really registered (a retry cannot leave the contract blocked).
 *
 * Once the buyer confirms the receipt code (legacy: the receipt link) is saved, only the registered
 * attempt is kept, without its code or private key: a reload can still verify the contract, and
 * the key lives on only in what the buyer saved (never sent to the server).
 *
 * Client-only in practice, written against a `Storage`-like interface for tests. Every storage
 * access is wrapped: `localStorage` can throw (private mode, disabled storage, quota).
 */

export type CheckoutStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type CheckoutKeyRecord = {
  /** 33-byte compressed hex. */
  pubkey: string;
  /** The refund address sent with this key. */
  refundAddress: string;
  /** Unix seconds when this attempt was sent. */
  registeredAt: number;
  /** 32-byte hex (legacy records); absent once the receipt link is saved. */
  privateKey?: string;
  /** 32 lowercase hex: the receipt code the key derives from; absent once the code is saved. */
  code?: string;
  /**
   * `"code"`: the key was born from a receipt code (its refund address is the key's own wallet).
   * Kept after the code is dropped, so verification asks the same question before and after the
   * buyer saved the code. Absent on legacy records (random key, typed refund address).
   */
  kind?: "code";
};

/** Attempts kept per payment (the oldest are dropped). */
export const MAX_CHECKOUT_ATTEMPTS = 5;

const PRIVATE_KEY = /^[0-9a-f]{64}$/;
const PUBKEY = /^0[23][0-9a-f]{64}$/;
const PROBE_KEY = "antigone-pay:storage-probe";

export const checkoutStorageKey = (paymentId: string) => `pay:${paymentId}`;

export function defaultCheckoutStorage(): CheckoutStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** True when the storage really accepts writes (it can exist and still throw). Leaves nothing. */
export function isStorageWritable(storage: CheckoutStorage | null = defaultCheckoutStorage()) {
  try {
    if (!storage) return false;
    storage.setItem(PROBE_KEY, "1");
    storage.removeItem(PROBE_KEY);
    return true;
  } catch {
    return false;
  }
}

/** A fresh random buyer key: private key hex and compressed pubkey hex. */
export function newBuyerKey(): { privateKey: string; pubkey: string } {
  const privateKey = bytesToHex(secp256k1.utils.randomSecretKey());
  return { privateKey, pubkey: derivePubkey(privateKey) };
}

/** One stored attempt; null when malformed or its private key or code is not its pubkey's. */
function parseRecord(value: unknown, paymentId: string): CheckoutKeyRecord | null {
  const v = value as Partial<CheckoutKeyRecord> | null;
  if (
    !v ||
    typeof v.pubkey !== "string" ||
    !PUBKEY.test(v.pubkey) ||
    typeof v.refundAddress !== "string" ||
    typeof v.registeredAt !== "number" ||
    !Number.isSafeInteger(v.registeredAt)
  ) {
    return null;
  }
  const record: CheckoutKeyRecord = {
    pubkey: v.pubkey,
    refundAddress: v.refundAddress,
    registeredAt: v.registeredAt,
  };
  if (v.privateKey !== undefined) {
    if (typeof v.privateKey !== "string" || !PRIVATE_KEY.test(v.privateKey)) return null;
    if (derivePubkey(v.privateKey) !== v.pubkey) return null;
    record.privateKey = v.privateKey;
  }
  if (v.code !== undefined) {
    const code = typeof v.code === "string" ? codeFromHex(v.code) : null;
    if (!code || receiptKeyFromCode(code, paymentId).pubkey !== v.pubkey) return null;
    record.code = v.code.toLowerCase();
  }
  // A code record written before `kind` existed is still code-born.
  if (v.kind === "code" || record.code) record.kind = "code";
  return record;
}

/** Parse the stored text: the valid attempts, oldest first. */
export function parseCheckoutKeys(raw: string | null, paymentId: string): CheckoutKeyRecord[] {
  if (!raw) return [];
  try {
    const keys = (JSON.parse(raw) as { keys?: unknown } | null)?.keys;
    if (!Array.isArray(keys)) return [];
    return keys
      .map((key) => {
        try {
          return parseRecord(key, paymentId);
        } catch {
          return null; // one unreadable record drops only itself
        }
      })
      .filter((r): r is CheckoutKeyRecord => r !== null);
  } catch {
    return [];
  }
}

export function readCheckoutKeys(
  paymentId: string,
  storage: CheckoutStorage | null = defaultCheckoutStorage()
): CheckoutKeyRecord[] {
  try {
    return parseCheckoutKeys(storage?.getItem(checkoutStorageKey(paymentId)) ?? null, paymentId);
  } catch {
    return [];
  }
}

function writeKeys(
  paymentId: string,
  keys: CheckoutKeyRecord[],
  storage: CheckoutStorage | null
): boolean {
  try {
    if (!storage) return false;
    storage.setItem(checkoutStorageKey(paymentId), JSON.stringify({ keys }));
    return true;
  } catch {
    return false;
  }
}

/** Record a new attempt (before it is sent). Returns false when storage is unavailable. */
export function addCheckoutAttempt(
  paymentId: string,
  record: CheckoutKeyRecord,
  storage: CheckoutStorage | null = defaultCheckoutStorage()
): boolean {
  const keys = [...readCheckoutKeys(paymentId, storage), record].slice(-MAX_CHECKOUT_ATTEMPTS);
  return writeKeys(paymentId, keys, storage);
}

/** The attempt that used `pubkey`, or null. */
export function findCheckoutKey(
  records: CheckoutKeyRecord[],
  pubkey: string | null | undefined
): CheckoutKeyRecord | null {
  return records.find((record) => record.pubkey === pubkey) ?? null;
}

/** The record's private key: stored (legacy), derived from its code, or null once forgotten. */
export function recordPrivateKey(record: CheckoutKeyRecord, paymentId: string): string | null {
  if (record.privateKey) return record.privateKey;
  const code = record.code ? codeFromHex(record.code) : null;
  return code ? receiptKeyFromCode(code, paymentId).privateKey : null;
}

/**
 * The receipt link is saved: keep only the registered attempt (`pubkey`), without its private
 * key and code; the other attempts were never registered and are dropped with their keys.
 */
export function forgetCheckoutPrivateKey(
  paymentId: string,
  pubkey: string,
  storage: CheckoutStorage | null = defaultCheckoutStorage()
): boolean {
  const record = findCheckoutKey(readCheckoutKeys(paymentId, storage), pubkey);
  if (!record) return false;
  const { refundAddress, registeredAt, kind } = record;
  const saved: CheckoutKeyRecord = { pubkey, refundAddress, registeredAt };
  if (kind) saved.kind = kind;
  return writeKeys(paymentId, [saved], storage);
}

/** `<origin>/receipt/<id>`: the receipt page, with no secret in it. */
export function receiptUrl(origin: string, paymentId: string): string {
  return `${origin.replace(/\/+$/, "")}/receipt/${paymentId}`;
}

/** Legacy: `<origin>/receipt/<id>#k=<hex private key>`; only for records that hold a private key. */
export function receiptLink(origin: string, paymentId: string, privateKey: string): string {
  return `${origin.replace(/\/+$/, "")}/receipt/${paymentId}#k=${privateKey}`;
}

/** The buyer key in a receipt link's fragment (`location.hash`, `#k=<hex>`), or null. */
export function parseReceiptKey(hash: string): { privateKey: string; pubkey: string } | null {
  const match = /^#k=([0-9a-fA-F]{64})$/.exec(hash);
  if (!match) return null;
  const privateKey = match[1].toLowerCase();
  try {
    return { privateKey, pubkey: derivePubkey(privateKey) };
  } catch {
    return null;
  }
}

export type ReceiptKeySource = "local" | "code" | "legacy-link";
type ReceiptKey = { privateKey: string; pubkey: string };

/**
 * The legacy fragment state after one read of `location.hash` (`parsed`: what it held, null when
 * empty or malformed). Idempotent: StrictMode runs the read twice, and the second one sees the
 * fragment already removed, so a null read never forgets a key the first read found.
 */
export function nextLegacyRead(
  current: { read: boolean; key: ReceiptKey | null },
  parsed: ReceiptKey | null
): { read: true; key: ReceiptKey | null } {
  return { read: true, key: parsed ?? current.key };
}

/**
 * Which key the receipt page uses. With the contract's `buyerPubkey` known, the first of local
 * record, legacy link, typed code that MATCHES it wins (a stale local attempt never blocks the
 * others); if none matches, the typed code (else the legacy link) is returned so the page can say
 * it is not this payment's. Without a `buyerPubkey` yet: local (newest), legacy, typed.
 */
export function pickReceiptKey(input: {
  paymentId: string;
  records: CheckoutKeyRecord[];
  buyerPubkey: string | null | undefined;
  legacy: ReceiptKey | null;
  typed: ReceiptKey | null;
}): { key: ReceiptKey; source: ReceiptKeySource } | null {
  const { paymentId, records, buyerPubkey, legacy, typed } = input;
  const candidates = records.filter((r) => r.privateKey || r.code);
  const asLocal = (record: CheckoutKeyRecord | undefined) => {
    const privateKey = record ? recordPrivateKey(record, paymentId) : null;
    return record && privateKey ? { privateKey, pubkey: record.pubkey } : null;
  };
  if (!buyerPubkey) {
    const local = asLocal(candidates[candidates.length - 1]);
    if (local) return { key: local, source: "local" };
    if (legacy) return { key: legacy, source: "legacy-link" };
    return typed ? { key: typed, source: "code" } : null;
  }
  const matches = (k: ReceiptKey | null) =>
    k && k.pubkey.toLowerCase() === buyerPubkey.toLowerCase();
  const local = asLocal(
    candidates.find((r) => r.pubkey.toLowerCase() === buyerPubkey.toLowerCase())
  );
  if (local) return { key: local, source: "local" };
  if (matches(legacy)) return { key: legacy!, source: "legacy-link" };
  if (matches(typed)) return { key: typed!, source: "code" };
  if (typed) return { key: typed, source: "code" };
  return legacy ? { key: legacy, source: "legacy-link" } : null;
}
