import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { contractBackupSchema, type ContractBackup } from "@/lib/contract-backup";
import { samePubkey } from "@/lib/auth/verify-signed-action";
import { formatPaymentLink, parsePaymentLink, type PaymentLink } from "@/lib/link-pin";
import { codeFromHex, receiptKeyFromCode } from "@/lib/receipt-code";
import type { RefundDestination } from "@/lib/refund-destination";
import { derivePubkey } from "@/lib/utils";

/**
 * The buyer's checkout key (spec 5: a random secp256k1 key generated at checkout), kept in
 * `localStorage` under `pay:<paymentId>` as `{ keys: [...], link }`, one entry per registration attempt.
 * `link` is the pin and token of the payment's link (`link-pin.ts`), so a reload without the fragment works.
 *
 * Every attempt uses a FRESH key and its entry records exactly what was sent with that key (refund
 * address, registration time) before the request leaves the browser, and is never rewritten. When
 * a response is lost and the buyer retries, the server's contract names the key of the attempt
 * that won, and `findCheckoutKey` returns that attempt's own values, so verification compares
 * against what was really registered (a retry cannot leave the contract blocked).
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
  /** 32-byte hex (legacy records); absent on code-born records. */
  privateKey?: string;
  /** 32 lowercase hex: the receipt code the key derives from; kept on the pay page, legacy records may lack it. */
  code?: string;
  /**
   * `"code"`: the key was born from a receipt code (its refund address is the key's own wallet).
   * Kept after the code is dropped, so verification asks the same question before and after the
   * buyer saved the code. Absent on legacy records (random key, typed refund address).
   */
  kind?: "code";
  /**
   * `"external"`: `refundAddress` is an address the buyer entered, not the key's own wallet. Absent on
   * legacy records, whose address was always typed.
   */
  refundTo?: "external";
  /** A Lightning address to offer when a refund is in the key's wallet. Never sent to the gateway. */
  refundLightning?: string;
  /**
   * The contract as this browser VERIFIED it: with the key above, all that is needed to dispute or
   * recover the payment when the gateway is gone. Absent until the verification succeeded, then
   * never replaced: a gateway that later shows another contract is caught by the difference.
   */
  contract?: ContractBackup;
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
  if (v.refundTo === "external") record.refundTo = "external";
  if (typeof v.refundLightning === "string") record.refundLightning = v.refundLightning;
  // A damaged backup, or one of another payment or key, drops only itself: the key still works.
  const backup = contractBackupSchema.safeParse(v.contract);
  if (
    backup.success &&
    backup.data.paymentId === paymentId &&
    samePubkey(backup.data.params.buyerPk, record.pubkey)
  ) {
    record.contract = backup.data;
  }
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

const stored = (keys: CheckoutKeyRecord[], link: PaymentLink | null) =>
  JSON.stringify({ keys, ...(link ? { link: formatPaymentLink(link) } : {}) });

/** The link in the stored text, or null. */
export function parseStoredLink(raw: string | null): PaymentLink | null {
  if (!raw) return null;
  try {
    const link = (JSON.parse(raw) as { link?: unknown } | null)?.link;
    return typeof link === "string" ? parsePaymentLink(link) : null;
  } catch {
    return null;
  }
}

export function readPaymentLink(
  paymentId: string,
  storage: CheckoutStorage | null = defaultCheckoutStorage()
): PaymentLink | null {
  try {
    return parseStoredLink(storage?.getItem(checkoutStorageKey(paymentId)) ?? null);
  } catch {
    return null;
  }
}

/**
 * Keep the link this browser opened, once its pin matched the order. The pin never changes afterwards (it is
 * what the browser holds the gateway to); the token may, with the gateway's key. True when it wrote.
 */
export function savePaymentLink(
  paymentId: string,
  link: PaymentLink,
  storage: CheckoutStorage | null = defaultCheckoutStorage()
): boolean {
  try {
    const known = readPaymentLink(paymentId, storage);
    if (!storage || (known && known.pin !== link.pin) || known?.token === link.token) return false;
    const keys = readCheckoutKeys(paymentId, storage);
    storage.setItem(checkoutStorageKey(paymentId), stored(keys, link));
    return true;
  } catch {
    return false;
  }
}

function writeKeys(
  paymentId: string,
  keys: CheckoutKeyRecord[],
  storage: CheckoutStorage | null
): boolean {
  try {
    if (!storage) return false;
    const link = readPaymentLink(paymentId, storage);
    storage.setItem(checkoutStorageKey(paymentId), stored(keys, link));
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

/**
 * Set the time of the attempt that used `pubkey` (same key, code and refund address; only
 * `registeredAt` changes). For an attempt the server never accepted: its `claimAt` is set at the
 * retry, so the browser's check needs the retry's time. Returns false when nothing was written.
 */
export function touchAttempt(
  paymentId: string,
  pubkey: string,
  registeredAt: number,
  storage: CheckoutStorage | null = defaultCheckoutStorage()
): boolean {
  const keys = readCheckoutKeys(paymentId, storage);
  // An attempt with a contract was accepted: its time is evidence and stays.
  if (!findCheckoutKey(keys, pubkey) || pinnedAttempt(keys)) return false;
  return writeKeys(
    paymentId,
    keys.map((record) => (record.pubkey === pubkey ? { ...record, registeredAt } : record)),
    storage
  );
}

/**
 * The attempt whose contract this browser verified and kept, or null. From then on this is THE
 * contract of the payment here: any other the gateway shows is a swap (`isSwapped`).
 */
export function pinnedAttempt(
  records: CheckoutKeyRecord[]
): (CheckoutKeyRecord & { contract: ContractBackup }) | null {
  const found = records.find((r) => r.contract);
  return found?.contract ? { ...found, contract: found.contract } : null;
}

/** True when the gateway shows another contract than the pinned one, or none at all. */
export function isSwapped(
  pinned: { contract: ContractBackup } | null,
  shown: { address: string } | null
): boolean {
  return pinned !== null && shown?.address !== pinned.contract.address;
}

/**
 * Store the verified contract next to the attempt whose key it names. Write-once per payment: once
 * any attempt has a contract nothing is written again. Returns true only when something was.
 */
export function saveContractBackup(
  paymentId: string,
  pubkey: string,
  contract: ContractBackup,
  storage: CheckoutStorage | null = defaultCheckoutStorage()
): boolean {
  const keys = readCheckoutKeys(paymentId, storage);
  const record = findCheckoutKey(keys, pubkey);
  const backup = contractBackupSchema.safeParse(contract);
  if (!record || !backup.success || pinnedAttempt(keys)) return false;
  return writeKeys(
    paymentId,
    keys.map((k) => (k === record ? { ...k, contract: backup.data } : k)),
    storage
  );
}

/**
 * What a retry with a pending attempt does, from the freshly fetched view (null: the fetch failed).
 * `resolve`: the view's contract names one of our keys, the earlier request committed.
 * `touch`: the view was fetched and has no contract, so the attempt was never accepted.
 * `post`: anything else (fetch failed, or a contract naming another key): send as is.
 * `refuse`: this browser already verified a contract of the payment, so there is nothing to register
 * again, whatever the gateway shows now.
 */
export function retryAction(
  view: { contract: { buyerPubkey: string } | null } | null,
  records: CheckoutKeyRecord[]
): "resolve" | "touch" | "post" | "refuse" {
  if (pinnedAttempt(records)) return "refuse";
  if (!view) return "post";
  if (!view.contract) return "touch";
  return findCheckoutKey(records, view.contract.buyerPubkey) ? "resolve" : "post";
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
 * The newest attempt that still holds a `code` or `privateKey`: a key this browser can sign a
 * retry with. Null when there is none (nothing was registered, or every code was saved and dropped).
 */
export function pendingAttempt(records: CheckoutKeyRecord[]): CheckoutKeyRecord | null {
  for (let i = records.length - 1; i >= 0; i--) {
    if (records[i].code || records[i].privateKey) return records[i];
  }
  return null;
}

/** What the buyer chose for refunds with this attempt. */
export function refundChoiceOf(record: CheckoutKeyRecord | null): RefundDestination {
  if (record?.refundTo === "external") return { address: record.refundAddress };
  return record?.refundLightning ? { lightning: record.refundLightning } : {};
}

export type ReceiptKeySource = "local" | "code";
type ReceiptKey = { privateKey: string; pubkey: string };

/**
 * Which key the pay page uses. With the contract's `buyerPubkey` known, the first of local
 * record, typed code that MATCHES it wins (a stale local attempt never blocks a typed code); if
 * none matches, the typed code is returned so the page can say it is not this payment's. Without
 * a `buyerPubkey` yet: local (newest), then typed.
 */
export function pickReceiptKey(input: {
  paymentId: string;
  records: CheckoutKeyRecord[];
  buyerPubkey: string | null | undefined;
  typed: ReceiptKey | null;
}): { key: ReceiptKey; source: ReceiptKeySource } | null {
  const { paymentId, records, buyerPubkey, typed } = input;
  const candidates = records.filter((r) => r.privateKey || r.code);
  const asLocal = (record: CheckoutKeyRecord | undefined) => {
    const privateKey = record ? recordPrivateKey(record, paymentId) : null;
    return record && privateKey ? { privateKey, pubkey: record.pubkey } : null;
  };
  if (!buyerPubkey) {
    const local = asLocal(candidates[candidates.length - 1]);
    if (local) return { key: local, source: "local" };
    return typed ? { key: typed, source: "code" } : null;
  }
  const local = asLocal(
    candidates.find((r) => r.pubkey.toLowerCase() === buyerPubkey.toLowerCase())
  );
  if (local) return { key: local, source: "local" };
  return typed ? { key: typed, source: "code" } : null;
}
