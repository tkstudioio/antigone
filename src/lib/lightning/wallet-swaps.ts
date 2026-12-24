// The Lightning swaps of a signed-in wallet, read from their stored records. Pure: nothing here loads
// the swap package.
import type { CorridorSwapRecord, Outcome } from "@arkade-os/swap";

import { invoicePaymentHash } from "@/lib/lightning/guards";
import { sendStatus, type SendStatus } from "@/lib/lightning/send";

/** The Web Lock and the IndexedDB database of an account's swaps. */
export const walletLightningName = (pubkey: string) => `antigone-pay-lightning-${pubkey}`;

export type ReceiveStatus =
  /** The invoice is shown and unpaid. */
  | "waiting"
  /** Paid: the sats are being claimed into the wallet. */
  | "arriving"
  | "received"
  /** Nobody paid the invoice in time. */
  | "expired"
  /** Paid but not claimed in time: the payer gets it back. */
  | "missed"
  | "stuck";

type Common = {
  /** The swap client's id (`recover` takes it). */
  id: string;
  paymentHash: string;
  bolt11: string | null;
  /** What the recipient gets: the invoice of a send, the wallet of a receive. */
  sats: number;
  /** What the payer pays, fee included. */
  giveSats: number;
  feeSats: number;
  createdAtSec: number;
  failure: string | null;
  blocked: boolean;
};

export type WalletSwap = Common &
  (
    | {
        direction: "send";
        /** `unsent`: refused before anything left the wallet. */
        status: SendStatus | "unsent";
        /** The wallet's transaction that paid the swap; null until it is known. */
        fundingTxid: string | null;
        refundTxid: string | null;
        /** Unix seconds from which an uncompleted send can come back. */
        refundAtSec: number;
      }
    | {
        direction: "receive";
        status: ReceiveStatus;
        claimTxid: string | null;
        expiresAtSec: number;
      }
  );

function sendState(record: CorridorSwapRecord, live?: Outcome): SendStatus | "unsent" {
  if (record.fundingNotSubmitted && record.fundingTxid === undefined) return "unsent";
  // A finished record wins: the client stops following it and only knows that it was funded.
  if (record.state === "settled") return "paid";
  if (record.state === "refunded") return "returned";
  if (live) return live === "cancelled" ? "unsent" : sendStatus(live);
  if (record.state === "failed" || record.state === "needs_counterparty") return "stuck";
  return "sending";
}

function receiveState(record: CorridorSwapRecord, nowSec: number, live?: Outcome): ReceiveStatus {
  if (record.state === "settled" || live === "claimed") return "received";
  // An invoice nobody paid ends the same way: only a spend of the lockup shows that it was paid.
  if (record.state === "refunded") return record.lockupSpendTxids?.length ? "missed" : "expired";
  if (record.state === "failed" || live === "failed") return "stuck";
  if (record.state === "needs_counterparty" || live === "needs_recovery") {
    // Past the claim window every unclaimed receive is reported this way, unpaid ones included.
    return nowSec < record.refundLocktime ? "stuck" : "expired";
  }
  if (record.state === "claimable" || record.state === "claimed" || live === "funded") {
    return "arriving";
  }
  return nowSec < record.expiresAt ? "waiting" : "expired";
}

/** `live`: the running client's outcome, which can be ahead of the stored record. */
export function toWalletSwap(
  record: CorridorSwapRecord,
  nowSec: number,
  live?: Outcome
): WalletSwap | null {
  if (record.kind !== "lightning_send" && record.kind !== "lightning_receive") return null;
  const instrument = record.route.take.instrument;
  const common: Common = {
    id: `rfq:${record.id}`,
    paymentHash: record.lock.hash,
    bolt11:
      record.artifact?.kind === "invoice"
        ? record.artifact.bolt11
        : instrument.kind === "invoice"
          ? instrument.bolt11
          : null,
    sats: Number(record.take.amount),
    giveSats: Number(record.give.amount),
    feeSats: Number(record.fee.amount),
    createdAtSec: record.createdAt,
    failure: record.failure ?? record.blockedReason ?? null,
    blocked: live === "needs_recovery" || record.state === "needs_counterparty",
  };
  if (record.kind === "lightning_send") {
    return {
      ...common,
      direction: "send",
      status: sendState(record, live),
      fundingTxid: record.fundingTxid ?? null,
      refundTxid: record.refundTxid ?? null,
      refundAtSec: record.refundLocktime,
    };
  }
  const { claimTxid } = record.profile;
  return {
    ...common,
    direction: "receive",
    status: receiveState(record, nowSec, live),
    claimTxid: typeof claimTxid === "string" ? claimTxid : null,
    expiresAtSec: record.expiresAt,
  };
}

/**
 * Why `bolt11` must not be paid, or null. A send that came back, or never left the wallet, may be
 * tried again; any other one may still reach the recipient.
 */
export function paymentConflict(swaps: readonly WalletSwap[], bolt11: string): string | null {
  const hash = invoicePaymentHash(bolt11);
  if (hash === null) return "This invoice cannot be read. Create a new one.";
  const same = swaps.filter((swap) => swap.paymentHash === hash);
  if (same.some((swap) => swap.direction === "receive")) {
    return "This is an invoice of this wallet: paying it would not move anything.";
  }
  // "returned" without the transaction that brought the sats back is not proven yet.
  const open = same.find(
    (swap) =>
      swap.status !== "unsent" &&
      !(swap.direction === "send" && swap.status === "returned" && swap.refundTxid)
  );
  if (!open) return null;
  return open.status === "paid"
    ? "This invoice was already paid from this wallet."
    : "A payment of this invoice is already in progress: paying it again could pay it twice.";
}

/** What a wallet transaction was, for the activity list. */
export type LightningMove = {
  role: "sent" | "returned" | "received";
  status: WalletSwap["status"];
  sats: number;
  feeSats: number;
  bolt11: string | null;
};

/** The wallet transactions made by swaps, by transaction id. */
export function lightningMoves(swaps: readonly WalletSwap[]): Map<string, LightningMove> {
  const moves = new Map<string, LightningMove>();
  for (const swap of swaps) {
    const move = (role: LightningMove["role"], txid: string | null) => {
      const { status, sats, feeSats, bolt11 } = swap;
      if (txid) moves.set(txid, { role, status, sats, feeSats, bolt11 });
    };
    if (swap.direction === "receive") move("received", swap.claimTxid);
    else {
      move("sent", swap.fundingTxid);
      move("returned", swap.refundTxid);
    }
  }
  return moves;
}

/** A missed receive is worth telling for a day: the money the user expected went back. */
const MISSED_SHOWN_SEC = 24 * 60 * 60;

/** The swaps the wallet page shows above the activity, newest first. */
export function openSwaps(swaps: readonly WalletSwap[], nowSec: number): WalletSwap[] {
  return swaps
    .filter((swap) =>
      swap.status === "missed"
        ? nowSec - swap.createdAtSec < MISSED_SHOWN_SEC
        : ["sending", "returning", "waiting", "arriving", "stuck"].includes(swap.status)
    )
    .sort((a, b) => b.createdAtSec - a.createdAtSec);
}
