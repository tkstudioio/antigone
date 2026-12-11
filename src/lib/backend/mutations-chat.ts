import "server-only";

import { db } from "@/db";
import { signedActionHash } from "@/lib/auth/verify-signed-action";
import { CHAT_CHAIN_CONFLICT_MESSAGE, chatGenesisHash } from "@/lib/chat-chain";
import { isChatWritable, partiesOf } from "@/lib/backend/query-chat";
import { SIGNED_ACTION_SELECT, toSignedActionRecord } from "@/lib/backend/signed-action-record";
import type { ChatMessageInput } from "@/validators/chat";

/** A refused chat write; `status` is the HTTP answer. */
export class ChatError extends Error {
  constructor(
    readonly status: 404 | 409 | 422 | 503,
    message: string
  ) {
    super(message);
    this.name = "ChatError";
  }
}

const isUnique = (err: unknown) =>
  typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";

/**
 * Store one signed message (`POST /api/chat/[id]/messages`, signer `chat-party`, so the sender is
 * already known to be a party). The server checks only what it can see: the payment has a dispute
 * and is still `paid` or `disputed`, the envelope is wrapped for exactly the three parties, and
 * `prevHash` is the current tail (409 otherwise; the `(chatId, prevHash)` unique index decides a
 * race). It never sees the plaintext. The chat row is created by the first message.
 */
export async function sendChatMessage(
  paymentId: string,
  sender: string,
  body: ChatMessageInput,
  action: { id: number }
): Promise<{ id: number }> {
  const payment = await db.payment.findUnique({
    where: { id: paymentId },
    select: { merchantPubkey: true, buyerPubkey: true, status: true, disputeActionId: true },
  });
  if (!payment) throw new ChatError(404, "Payment not found");
  if (!isChatWritable(payment)) {
    throw new ChatError(409, "The chat is open only while a dispute is open or being decided");
  }
  const { merchant, buyer, arbiter } = partiesOf(payment);
  if (!buyer || !arbiter) throw new ChatError(503, "The chat is not available");

  const wanted = [merchant, buyer, arbiter].sort();
  const given = body.keys.map((k) => k.recipientPubkey).sort();
  if (wanted.some((k, i) => k !== given[i])) {
    throw new ChatError(
      422,
      "The message must be wrapped for the merchant, the buyer and the arbiter"
    );
  }

  const chat = await db.chat
    .create({ data: { paymentId }, select: { id: true } })
    .catch(async (err: unknown) => {
      if (!isUnique(err)) throw err;
      return db.chat.findUniqueOrThrow({ where: { paymentId }, select: { id: true } });
    });

  const tail = await db.message.findFirst({
    where: { chatId: chat.id },
    orderBy: { id: "desc" },
    select: { signedAction: { select: SIGNED_ACTION_SELECT } },
  });
  const tailRecord = toSignedActionRecord(tail?.signedAction);
  const expected = tailRecord ? signedActionHash(tailRecord) : chatGenesisHash(paymentId);
  if (body.prevHash !== expected) throw new ChatError(409, CHAT_CHAIN_CONFLICT_MESSAGE);

  try {
    return await db.message.create({
      data: {
        chatId: chat.id,
        senderPubkey: sender,
        ciphertext: body.ciphertext,
        prevHash: body.prevHash,
        signedActionId: action.id,
        // The server, not the client, says who wrapped the keys.
        keys: {
          create: body.keys.map((k) => ({
            recipientPubkey: k.recipientPubkey,
            wrapperPubkey: sender,
            wrappedCek: k.wrappedCek,
          })),
        },
      },
      select: { id: true },
    });
  } catch (err) {
    if (isUnique(err)) throw new ChatError(409, CHAT_CHAIN_CONFLICT_MESSAGE);
    throw err;
  }
}
