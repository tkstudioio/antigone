import "server-only";

import { db, lenientDb } from "@/db";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { getAdminPubkey } from "@/lib/backend/admin-key";
import {
  SIGNED_ACTION_SELECT,
  actionOf,
  toSignedActionRecord,
} from "@/lib/backend/signed-action-record";
import { CHAT_PAGE_SIZE } from "@/validators/chat";

/**
 * Reads of a payment's dispute chat (docs/crypto/chat.md). The server stores and returns
 * ciphertext only; who may read or write is the payment's merchant, buyer and the arbiter.
 */

/** Payment statuses in which the chat can be written (reading stays possible afterwards). */
export const CHAT_WRITABLE_STATUSES = ["paid", "disputed"];

type ChatPartyKeys = {
  merchant: string;
  /** Null until a buyer registered (then there is no dispute to talk about). */
  buyer: string | null;
  /** `ADMIN_PUBKEY`; null when unset. */
  arbiter: string | null;
};

export type ChatMessageDto = {
  id: number;
  senderPubkey: string;
  sentAt: string;
  /** The signed request that created the message: clients verify it and read its signed body. */
  action: SignedActionRecord | null;
};

/**
 * One page of a chat. It names no party keys on purpose: a browser takes them from the verified
 * contract and its arbiter pin, never from here.
 */
export type ChatReadDto = {
  /** Whether a message can be sent now (dispute opened, payment `paid` or `disputed`). */
  writable: boolean;
  /** Messages after the requested one, oldest first, at most `CHAT_PAGE_SIZE`. */
  messages: ChatMessageDto[];
  /** More messages follow: ask again with `after` = the last id of this page. */
  hasMore: boolean;
};

type PartyRow = {
  merchantPubkey: string;
  buyerPubkey: string | null;
  status: string;
  disputeActionId: number | null;
};

const PARTY_SELECT = {
  merchantPubkey: true,
  buyerPubkey: true,
  status: true,
  disputeActionId: true,
} as const;

export function partiesOf(p: PartyRow): ChatPartyKeys {
  return { merchant: p.merchantPubkey, buyer: p.buyerPubkey, arbiter: getAdminPubkey() };
}

/**
 * A chat can be written while the payment is `disputed` (the watcher saw the dispute on the
 * indexer), or still `paid` with a reason the buyer signed. The second is only the buyer's word:
 * the server cannot tell whether the txid in it is real, and must not lock out a buyer whose
 * dispute the watcher has not read yet. It is therefore writable, within the smaller budget of
 * {@link isDisputeConfirmed}.
 */
export function isChatWritable(p: PartyRow): boolean {
  return (
    CHAT_WRITABLE_STATUSES.includes(p.status) &&
    (isDisputeConfirmed(p) || p.disputeActionId !== null)
  );
}

/** Whether the server itself saw the dispute (the status only the watcher sets). */
export function isDisputeConfirmed(p: Pick<PartyRow, "status">): boolean {
  return p.status === "disputed";
}

/** The keys allowed to use the payment's chat, or null for an unknown payment. */
export async function chatPartyKeys(paymentId: string): Promise<string[] | null> {
  const p = await db.payment.findUnique({ where: { id: paymentId }, select: PARTY_SELECT });
  if (!p) return null;
  const { merchant, buyer, arbiter } = partiesOf(p);
  return [merchant, buyer, arbiter].filter((k): k is string => k !== null);
}

/** One page of the chat, the messages after id `after`, in order. Null for an unknown payment. */
export async function readChat(paymentId: string, after = 0): Promise<ChatReadDto | null> {
  const payment = await db.payment.findUnique({
    where: { id: paymentId },
    select: { ...PARTY_SELECT, chat: { select: { id: true } } },
  });
  if (!payment) return null;
  const rows = payment.chat
    ? await lenientDb.message.findMany({
        where: { chatId: payment.chat.id, id: { gt: after } },
        // Within a chat ids follow the chain: a message can only be stored once its predecessor is.
        orderBy: { id: "asc" },
        take: CHAT_PAGE_SIZE + 1,
        include: { signedAction: { select: SIGNED_ACTION_SELECT } },
      })
    : [];
  return {
    writable: isChatWritable(payment),
    hasMore: rows.length > CHAT_PAGE_SIZE,
    messages: rows.slice(0, CHAT_PAGE_SIZE).map((m) => ({
      id: m.id,
      senderPubkey: m.senderPubkey,
      sentAt: m.sentAt.toISOString(),
      action: actionOf(toSignedActionRecord(m.signedAction), {
        pubkey: m.senderPubkey,
        method: "POST",
        path: `/api/chat/${paymentId}/messages`,
      }),
    })),
  };
}
