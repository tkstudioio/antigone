import "server-only";

import { db } from "@/db";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { getAdminPubkey } from "@/lib/backend/admin-key";
import { SIGNED_ACTION_SELECT, toSignedActionRecord } from "@/lib/backend/signed-action-record";

/**
 * Reads of a payment's dispute chat (docs/crypto/chat.md). The server stores and returns
 * ciphertext only; who may read or write is the payment's merchant, buyer and the arbiter.
 */

/** Payment statuses in which the chat can be written (reading stays possible afterwards). */
export const CHAT_WRITABLE_STATUSES = ["paid", "disputed"];

export type ChatPartiesDto = {
  merchant: string;
  /** Null until a buyer registered (then there is no dispute to talk about). */
  buyer: string | null;
  /** `ADMIN_PUBKEY`; null when unset. */
  arbiter: string | null;
};

export type ChatMessageDto = {
  id: number;
  senderPubkey: string;
  ciphertext: string;
  sentAt: string;
  /** The signed request that created the message: clients verify it and read the signed body. */
  action: SignedActionRecord | null;
  /** The caller's own wrapped content key (and who wrapped it); null when none was stored. */
  wrappedCek: string | null;
  wrapperPubkey: string | null;
};

export type ChatReadDto = {
  parties: ChatPartiesDto;
  /** Whether a message can be sent now (dispute opened, payment `paid` or `disputed`). */
  writable: boolean;
  messages: ChatMessageDto[];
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

export function partiesOf(p: PartyRow): ChatPartiesDto {
  return { merchant: p.merchantPubkey, buyer: p.buyerPubkey, arbiter: getAdminPubkey() };
}

/** A chat can be written only for a payment with a dispute, while `paid` or `disputed`. */
export function isChatWritable(p: PartyRow): boolean {
  return (
    CHAT_WRITABLE_STATUSES.includes(p.status) &&
    (p.status === "disputed" || p.disputeActionId !== null)
  );
}

/** The keys allowed to use the payment's chat, or null for an unknown payment. */
export async function chatPartyKeys(paymentId: string): Promise<string[] | null> {
  const p = await db.payment.findUnique({ where: { id: paymentId }, select: PARTY_SELECT });
  if (!p) return null;
  const { merchant, buyer, arbiter } = partiesOf(p);
  return [merchant, buyer, arbiter].filter((k): k is string => k !== null);
}

/** The whole chat in order, with the viewer's own key per message. Null for an unknown payment. */
export async function readChat(paymentId: string, viewer: string): Promise<ChatReadDto | null> {
  const payment = await db.payment.findUnique({
    where: { id: paymentId },
    select: { ...PARTY_SELECT, chat: { select: { id: true } } },
  });
  if (!payment) return null;
  const rows = payment.chat
    ? await db.message.findMany({
        where: { chatId: payment.chat.id },
        // Ids are monotonic: the hash chain is verified in this order.
        orderBy: { id: "asc" },
        include: {
          keys: { where: { recipientPubkey: viewer } },
          signedAction: { select: SIGNED_ACTION_SELECT },
        },
      })
    : [];
  return {
    parties: partiesOf(payment),
    writable: isChatWritable(payment),
    messages: rows.map((m) => ({
      id: m.id,
      senderPubkey: m.senderPubkey,
      ciphertext: m.ciphertext,
      sentAt: m.sentAt.toISOString(),
      action: toSignedActionRecord(m.signedAction),
      wrappedCek: m.keys[0]?.wrappedCek ?? null,
      wrapperPubkey: m.keys[0]?.wrapperPubkey ?? null,
    })),
  };
}
