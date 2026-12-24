import type { ArkTransaction } from "@arkade-os/sdk";
import type { LightningMove } from "@/lib/lightning/wallet-swaps";
import type { SendLogEntry } from "@/lib/wallet/send-log";

/**
 * Turns the SDK's wallet history (a net effect per transaction: no counterparty, no purpose) into
 * rows a person can read, using what this device and the gateway know: the merchant's payments
 * (txid → payment), the local send log (where each send went) and the accounts saved on the device.
 * Pure: no I/O, so every rule is unit-tested.
 */

export type ActivityKind =
  /** Money from one of the merchant's payments (release, claim, partial refund, verdict share). */
  | "payout"
  /** A spend of one of the merchant's payment contracts that left this wallet. */
  | "refund-sent"
  /** Between this account's own addresses or to another account saved on this device. */
  | "self"
  | "external-out"
  | "external-in"
  /** Paid out of this wallet to a Lightning invoice or address, through a swap. */
  | "lightning-out"
  /** Received from a Lightning wallet, through a swap. */
  | "lightning-in"
  /** A Lightning payment that did not go through, back in the wallet. */
  | "lightning-returned"
  /** On-chain Bitcoin added to the wallet (boarding). */
  | "deposit"
  /** A send to an on-chain Bitcoin address (collaborative exit). */
  | "withdrawal"
  /** Renewals and settlements of the wallet's own funds: hidden unless asked for. */
  | "maintenance";

/** The facts about a payment the wallet shows (`GET /api/merchant/wallet/payments`). */
export type ActivityPayment = {
  id: string;
  description: string;
  reference: string | null;
  status: string;
};

export type ClassifyContext = {
  /** Payments of this merchant by transaction id. Empty for the admin wallet. */
  payments?: ReadonlyMap<string, ActivityPayment>;
  /** This wallet's transactions that belong to a Lightning swap (`lightningMoves`). */
  lightning?: ReadonlyMap<string, LightningMove>;
  /** The local send log of this account (see `send-log.ts`). */
  sendLog?: readonly SendLogEntry[];
  /** Display names of the accounts saved on this device, by pubkey. */
  accountNames?: ReadonlyMap<string, string>;
  ownPubkey?: string;
};

export type Activity = {
  /** The transaction id the row is known by (`/wallet?tx=<id>`). */
  id: string;
  kind: ActivityKind;
  title: string;
  /** One quiet line under the title. */
  subtitle: string;
  /** Where clicking the row leads outside the wallet (the payment of a payout). */
  href?: string;
  /** The other side when known: the full address, or the name of one of the user's accounts. */
  counterparty?: string;
  /** `counterparty` is an account of this device (then it is a name, not an address). */
  counterpartyIsAccount?: boolean;
  payment?: ActivityPayment;
  /** A Lightning payment: what the recipient gets and the fee on top (sats). */
  lightning?: { sats: number; feeSats: number };
  incoming: boolean;
  /** Net sats, always positive; `incoming` gives the sign. */
  amount: number;
  /** Not final yet. */
  pending: boolean;
  createdAt: number;
  explorerUrl: string | null;
  /** A plain transfer between addresses: no smart contract, so no receipt. */
  directTransfer: boolean;
};

/** An unlogged spend through a batch at or below this is the fee of a renewal, not a withdrawal. */
export const MAINTENANCE_MAX_SATS = 2_000;

const ARKADE_EXPLORER = "https://explorer.mutinynet.arkade.sh/tx/";
const BITCOIN_EXPLORER = "https://mutinynet.com/tx/";

export function shortenAddress(value: string, head = 10, tail = 6): string {
  return value.length <= head + tail + 1 ? value : `${value.slice(0, head)}…${value.slice(-tail)}`;
}

/** The id a transaction is known by: Arkade txid, else batch commitment, else boarding. */
export function activityTxid(tx: ArkTransaction): string | null {
  return tx.key.arkTxid || tx.key.commitmentTxid || tx.key.boardingTxid || null;
}

/** Every transaction id that may identify `tx` in a payment's `txids` or the send log. */
export function activityTxids(tx: ArkTransaction): string[] {
  return [tx.key.arkTxid, tx.key.commitmentTxid, tx.key.boardingTxid].filter(Boolean);
}

const paymentLabel = (payment: ActivityPayment) =>
  payment.description.trim() || payment.reference?.trim() || "a payment";

/** The part of a row that a Lightning swap decides. Without `move` only the send log knows it. */
function describeLightning(
  move: LightningMove | undefined,
  destination: string | undefined,
  pending: boolean
): Pick<Activity, "kind" | "title" | "subtitle" | "pending" | "directTransfer"> &
  Partial<Activity> {
  if (move?.role === "received") {
    return {
      kind: "lightning-in",
      title: "Received over Lightning",
      subtitle: "From a Lightning wallet",
      pending,
      directTransfer: false,
    };
  }
  if (move?.role === "returned") {
    return {
      kind: "lightning-returned",
      title: "Lightning payment came back",
      subtitle: "It did not go through",
      pending,
      directTransfer: false,
    };
  }
  const counterparty = destination ?? move?.bolt11 ?? undefined;
  const to = counterparty ? shortenAddress(counterparty, 24, 6) : "To a Lightning wallet";
  const status = move?.status;
  const subtitle =
    status === "sending"
      ? `On its way · ${to}`
      : status === "returning" || status === "stuck"
        ? "Did not go through · not back yet"
        : status === "returned"
          ? "Did not go through · came back"
          : to;
  return {
    kind: "lightning-out",
    title: "Sent over Lightning",
    subtitle,
    counterparty,
    lightning: move && { sats: move.sats, feeSats: move.feeSats },
    pending: pending || status === "sending" || status === "returning" || status === "stuck",
    directTransfer: false,
  };
}

export function classifyTransaction(tx: ArkTransaction, context: ClassifyContext = {}): Activity {
  const ids = activityTxids(tx);
  const incoming = (tx.type as string) === "RECEIVED";
  const id = activityTxid(tx) ?? `${tx.createdAt}-${tx.type}-${tx.amount}`;
  const boarding = !!tx.key.boardingTxid && !tx.key.arkTxid;
  const explorerUrl = !ids.length
    ? null
    : `${boarding ? BITCOIN_EXPLORER : ARKADE_EXPLORER}${activityTxid(tx)}`;

  const base = {
    id,
    incoming,
    amount: Math.abs(tx.amount),
    pending: !tx.settled,
    createdAt: tx.createdAt,
    explorerUrl,
  };

  const payment = ids.map((txid) => context.payments?.get(txid)).find((p) => !!p);
  const logged = context.sendLog?.filter((e) => ids.includes(e.txid)) ?? [];
  const out = logged.find((e) => (e.direction ?? "out") === "out");
  const inc = logged.find((e) => e.direction === "in");
  const nameOf = (pubkey?: string) => (pubkey ? context.accountNames?.get(pubkey) : undefined);

  // 1. On-chain Bitcoin added to the wallet.
  if (incoming && (boarding || tx.tag === "boarding")) {
    return {
      ...base,
      kind: "deposit",
      title: "Added from the Bitcoin network",
      subtitle: tx.settled ? "On-chain deposit" : "Incoming · confirming",
      directTransfer: true,
    };
  }

  // 2. Money of one of the merchant's payments.
  if (payment) {
    const href = `/payments/${payment.id}`;
    return incoming
      ? {
          ...base,
          kind: "payout",
          title: `Payment from ${paymentLabel(payment)}`,
          subtitle: "Paid out",
          href,
          payment,
          directTransfer: false,
        }
      : {
          ...base,
          kind: "refund-sent",
          title: `Payment ${paymentLabel(payment)}`,
          subtitle: "Spent from the payment",
          href,
          payment,
          directTransfer: false,
        };
  }

  // 3. Lightning swaps run in this browser.
  const move = ids.map((txid) => context.lightning?.get(txid)).find((m) => !!m);
  if (move || out?.kind === "lightning") {
    return { ...base, ...describeLightning(move, out?.destination, base.pending) };
  }

  // 4. A send recorded on this device.
  if (out) {
    if (out.kind === "self") {
      const own = !out.toAccountPubkey || out.toAccountPubkey === context.ownPubkey;
      const name = own ? undefined : nameOf(out.toAccountPubkey);
      return {
        ...base,
        kind: "self",
        title: own ? "Between your own addresses" : `To your account ${name ?? "on this device"}`,
        subtitle: "Between your wallets",
        counterparty: name ?? out.destination,
        counterpartyIsAccount: !!name,
        directTransfer: true,
      };
    }
    if (out.kind === "onchain") {
      return {
        ...base,
        kind: "withdrawal",
        title: "Sent to a Bitcoin address",
        subtitle: `${shortenAddress(out.destination)} · arrives after network confirmation`,
        counterparty: out.destination,
        directTransfer: true,
      };
    }
    return {
      ...base,
      kind: "external-out",
      title: "Sent to external wallet",
      subtitle: shortenAddress(out.destination),
      counterparty: out.destination,
      directTransfer: true,
    };
  }

  // 5. A receive recorded on this device (sent from another account saved here).
  if (incoming && inc) {
    const name = nameOf(inc.fromAccountPubkey);
    return {
      ...base,
      kind: "self",
      title: `From your account ${name ?? "on this device"}`,
      subtitle: "Between your wallets",
      counterparty: name ?? inc.destination,
      counterpartyIsAccount: !!name,
      directTransfer: true,
    };
  }

  // 6. A spend through a batch with no recorded destination: a renewal fee, or an exit made
  // elsewhere.
  if (!incoming && !tx.key.arkTxid && (tx.key.commitmentTxid || tx.tag === "exit")) {
    if (tx.amount <= MAINTENANCE_MAX_SATS) {
      return {
        ...base,
        kind: "maintenance",
        title: "Network upkeep",
        subtitle: "Renewal of your funds",
        directTransfer: false,
      };
    }
    return {
      ...base,
      kind: "withdrawal",
      title: "Sent to a Bitcoin address",
      subtitle: "Arrives after network confirmation",
      directTransfer: true,
    };
  }

  // 7. Everything else: a transfer with an outside wallet.
  return incoming
    ? {
        ...base,
        kind: "external-in",
        title: "Received",
        subtitle: "From an external wallet",
        directTransfer: true,
      }
    : {
        ...base,
        kind: "external-out",
        title: "Sent to external wallet",
        subtitle: "Destination not saved on this device",
        directTransfer: true,
      };
}

/** Classifies a whole history, newest first. */
export function classifyHistory(
  history: readonly ArkTransaction[],
  context: ClassifyContext = {}
): Activity[] {
  return history
    .map((tx) => classifyTransaction(tx, context))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export type ActivityGroup = { label: string; items: Activity[] };

const DAY = 24 * 60 * 60 * 1000;
const startOfDay = (ms: number) => new Date(new Date(ms).setHours(0, 0, 0, 0)).getTime();

/** "Today", "Yesterday", else the date: the group heading of a row. */
export function dayLabel(createdAt: number, now = Date.now()): string {
  const diff = Math.round((startOfDay(now) - startOfDay(createdAt)) / DAY);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return new Date(createdAt).toLocaleDateString("en-US", { dateStyle: "medium" });
}

/** Groups rows (already newest first) under their relative-day heading, keeping their order. */
export function groupByDay(items: readonly Activity[], now = Date.now()): ActivityGroup[] {
  const groups: ActivityGroup[] = [];
  for (const item of items) {
    const label = dayLabel(item.createdAt, now);
    const last = groups[groups.length - 1];
    if (last?.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }
  return groups;
}
