import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { derivePubkey } from "@/lib/utils";

/**
 * The buyer's checkout key (spec 5: a random secp256k1 key generated at checkout). It lives in
 * `localStorage` under `pay:<paymentId>` until the buyer confirms the receipt link is saved; then
 * only the private key is dropped, and the record keeps the non-secret facts this browser chose
 * (pubkey, refund address, registration time) so a reload can still verify the contract. The
 * private key never reaches the server: it travels only in the receipt link's fragment.
 *
 * Client-only in practice, written against a `Storage`-like interface for tests. Every storage
 * access is wrapped: `localStorage` can throw (private mode, disabled storage, quota).
 */

export type CheckoutStorage = Pick<Storage, "getItem" | "setItem">;

export type CheckoutKeyRecord = {
  /** 33-byte compressed hex. */
  pubkey: string;
  /** The refund address the buyer entered. */
  refundAddress: string;
  /** Unix seconds of the (last) registration request this browser sent. */
  registeredAt: number;
  /** 32-byte hex; absent once the receipt link is saved. */
  privateKey?: string;
};

const PRIVATE_KEY = /^[0-9a-f]{64}$/;
const PUBKEY = /^0[23][0-9a-f]{64}$/;

export const checkoutStorageKey = (paymentId: string) => `pay:${paymentId}`;

export function defaultCheckoutStorage(): CheckoutStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** True when the storage really accepts writes (it can exist and still throw on `setItem`). */
export function isStorageWritable(storage: CheckoutStorage | null = defaultCheckoutStorage()) {
  try {
    if (!storage) return false;
    storage.setItem("antigone-pay:storage-probe", "1");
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

/** Parse a stored record; null when absent, malformed, or its private key is not its pubkey's. */
export function parseCheckoutKey(raw: string | null): CheckoutKeyRecord | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<CheckoutKeyRecord> | null;
    if (
      !value ||
      typeof value.pubkey !== "string" ||
      !PUBKEY.test(value.pubkey) ||
      typeof value.refundAddress !== "string" ||
      typeof value.registeredAt !== "number" ||
      !Number.isSafeInteger(value.registeredAt)
    ) {
      return null;
    }
    const record: CheckoutKeyRecord = {
      pubkey: value.pubkey,
      refundAddress: value.refundAddress,
      registeredAt: value.registeredAt,
    };
    if (value.privateKey !== undefined) {
      if (typeof value.privateKey !== "string" || !PRIVATE_KEY.test(value.privateKey)) return null;
      if (derivePubkey(value.privateKey) !== value.pubkey) return null;
      record.privateKey = value.privateKey;
    }
    return record;
  } catch {
    return null;
  }
}

export function readCheckoutKey(
  paymentId: string,
  storage: CheckoutStorage | null = defaultCheckoutStorage()
): CheckoutKeyRecord | null {
  try {
    return parseCheckoutKey(storage?.getItem(checkoutStorageKey(paymentId)) ?? null);
  } catch {
    return null;
  }
}

/** Store the record. Returns false when storage is unavailable. */
export function writeCheckoutKey(
  paymentId: string,
  record: CheckoutKeyRecord,
  storage: CheckoutStorage | null = defaultCheckoutStorage()
): boolean {
  try {
    if (!storage) return false;
    storage.setItem(checkoutStorageKey(paymentId), JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

/** The receipt link is saved: keep the record, drop the private key. */
export function forgetCheckoutPrivateKey(
  paymentId: string,
  storage: CheckoutStorage | null = defaultCheckoutStorage()
): boolean {
  const record = readCheckoutKey(paymentId, storage);
  if (!record) return false;
  const { pubkey, refundAddress, registeredAt } = record;
  return writeCheckoutKey(paymentId, { pubkey, refundAddress, registeredAt }, storage);
}

/** `<origin>/receipt/<id>#k=<hex private key>`: the key stays in the fragment, never sent. */
export function receiptLink(origin: string, paymentId: string, privateKey: string): string {
  return `${origin.replace(/\/+$/, "")}/receipt/${paymentId}#k=${privateKey}`;
}
