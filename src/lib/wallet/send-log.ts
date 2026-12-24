/**
 * A small, local record of the transfers made from this browser. The SDK history knows the net
 * effect of a transaction but not where it went, so the destination is written down at send time.
 * It lives in `localStorage` (one entry per account pubkey) and does NOT survive a device change,
 * a cleared browser or a restore: such sends still show, just as "Sent" without a destination.
 */

export type SendLogKind = "self" | "external" | "onchain" | "lightning";

export type SendLogEntry = {
  /** The id `wallet.send` / `Ramps.offboard` returned (Arkade txid, or the batch commitment txid). */
  txid: string;
  /** `out`: made from this account (default). `in`: written for the recipient account on this device. */
  direction?: "out" | "in";
  /**
   * The destination as typed, or (for `in`) the address of the sending account. For `lightning`: the
   * Lightning address, or the invoice.
   */
  destination: string;
  /**
   * `self`: an address of this account or of another account on this device. `lightning`: `txid` is
   * the transaction that funded the swap.
   */
  kind: SendLogKind;
  /** For `self` + `out`: the destination account (this account's own pubkey for its own address). */
  toAccountPubkey?: string;
  /** For `in`: the account on this device that sent the funds. */
  fromAccountPubkey?: string;
  amount: number;
  createdAt: number;
};

/** Newest entries kept per account; older ones fall off. */
export const SEND_LOG_MAX_ENTRIES = 500;

export const sendLogKey = (pubkey: string) => `antigone-pay-send-log-${pubkey}`;

type LogStorage = Pick<Storage, "getItem" | "setItem">;

const isEntry = (value: unknown): value is SendLogEntry => {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.txid === "string" &&
    typeof v.destination === "string" &&
    (v.kind === "self" ||
      v.kind === "external" ||
      v.kind === "onchain" ||
      v.kind === "lightning") &&
    typeof v.amount === "number" &&
    typeof v.createdAt === "number"
  );
};

/** The log of `pubkey`; an unreadable or tampered store is an empty log. */
export function readSendLog(storage: LogStorage | undefined, pubkey: string): SendLogEntry[] {
  if (!storage) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(sendLogKey(pubkey)) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isEntry) : [];
  } catch {
    return [];
  }
}

/** Appends `entry` to the log of `pubkey` (best effort: a full or blocked store loses the label). */
export function appendSendLog(
  storage: LogStorage | undefined,
  pubkey: string,
  entry: SendLogEntry
): void {
  if (!storage) return;
  try {
    const next = [...readSendLog(storage, pubkey).filter((e) => !sameEntry(e, entry)), entry]
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(-SEND_LOG_MAX_ENTRIES);
    storage.setItem(sendLogKey(pubkey), JSON.stringify(next));
  } catch {
    // The transfer already happened; only its label is lost.
  }
}

const sameEntry = (a: SendLogEntry, b: SendLogEntry) =>
  a.txid === b.txid && (a.direction ?? "out") === (b.direction ?? "out");

/** The browser's `localStorage`, or undefined during SSR or when it is blocked. */
export function browserStorage(): LogStorage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}
