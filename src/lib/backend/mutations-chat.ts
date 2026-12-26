import "server-only";

import { db, lenientDb } from "@/db";
import { signedActionHash } from "@/lib/auth/verify-signed-action";
import { CHAT_CHAIN_CONFLICT_MESSAGE, chatGenesisHash, sealedForParties } from "@/lib/chat-chain";
import { isChatWritable, isDisputeConfirmed, partiesOf } from "@/lib/backend/query-chat";
import { SIGNED_ACTION_SELECT, toSignedActionRecord } from "@/lib/backend/signed-action-record";
import {
  CHAT_MAX_MESSAGES,
  CHAT_MAX_MESSAGES_PER_SENDER,
  CHAT_MAX_PER_WINDOW,
  CHAT_MAX_UNCONFIRMED_PER_SENDER,
  CHAT_WINDOW_MS,
  type ChatMessageInput,
} from "@/validators/chat";

/** A refused chat write; `status` is the HTTP answer. */
export class ChatError extends Error {
  constructor(
    readonly status: 404 | 409 | 422 | 429 | 503,
    message: string
  ) {
    super(message);
    this.name = "ChatError";
  }
}

const isUnique = (err: unknown) =>
  typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";

/**
 * Refuse a sender over its budget. Call it AFTER reading the tail: a message is stored only if that
 * tail is still the last one, so nothing can be added between this count and the insert.
 */
async function assertWithinLimits(chatId: number, sender: string, confirmed: boolean, now: Date) {
  const [total, own, recent] = await Promise.all([
    db.message.count({ where: { chatId } }),
    db.message.count({ where: { chatId, senderPubkey: sender } }),
    db.message.count({
      where: {
        chatId,
        senderPubkey: sender,
        sentAt: { gt: new Date(now.getTime() - CHAT_WINDOW_MS) },
      },
    }),
  ]);
  if (own >= CHAT_MAX_MESSAGES_PER_SENDER || total >= CHAT_MAX_MESSAGES) {
    throw new ChatError(409, "This chat is full: no more messages can be sent");
  }
  if (!confirmed && own >= CHAT_MAX_UNCONFIRMED_PER_SENDER) {
    throw new ChatError(
      409,
      "You can write more once the dispute is confirmed on the network. Try again in a few minutes."
    );
  }
  if (recent >= CHAT_MAX_PER_WINDOW) {
    throw new ChatError(429, "Too many messages. Try again in a few minutes.");
  }
}

/**
 * Store one signed message (`POST /api/chat/[id]/messages`, signer `chat-party`, so the sender is
 * already known to be a party). The server checks only what it can see: the payment has a dispute
 * and is still `paid` or `disputed`, the envelope names exactly the three parties, `prevHash` is
 * the current tail (409 otherwise; the `(chatId, prevHash)` unique index decides a race), and the
 * sender is within its limits. It never sees the plaintext. The chat row is created by the first
 * message; the envelope stays in the signed action's body, the only place clients read it from.
 */
async function storeMessage(
  paymentId: string,
  sender: string,
  body: ChatMessageInput,
  action: { id: number },
  now: Date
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
  if (!sealedForParties(body.keys, [merchant, buyer, arbiter])) {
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

  // Only the envelope is hashed: a body that does not open must not close the chat.
  const tail = await lenientDb.message.findFirst({
    where: { chatId: chat.id },
    orderBy: { id: "desc" },
    select: { signedAction: { select: SIGNED_ACTION_SELECT } },
  });
  const tailRecord = toSignedActionRecord(tail?.signedAction);
  const expected = tailRecord ? signedActionHash(tailRecord) : chatGenesisHash(paymentId);
  if (body.prevHash !== expected) throw new ChatError(409, CHAT_CHAIN_CONFLICT_MESSAGE);
  await assertWithinLimits(chat.id, sender, isDisputeConfirmed(payment), now);

  try {
    return await db.message.create({
      data: {
        chatId: chat.id,
        senderPubkey: sender,
        prevHash: body.prevHash,
        signedActionId: action.id,
        sentAt: now,
      },
      select: { id: true },
    });
  } catch (err) {
    if (isUnique(err)) throw new ChatError(409, CHAT_CHAIN_CONFLICT_MESSAGE);
    throw err;
  }
}

/**
 * {@link storeMessage}, and for a refused message drop the body `signedRoute` already stored: its
 * nonce must stay (anti-replay), but up to 10 KB of text nobody will read must not, or the limits
 * above would bound the chat and not the database.
 */
export async function sendChatMessage(
  paymentId: string,
  sender: string,
  body: ChatMessageInput,
  action: { id: number },
  now = new Date()
): Promise<{ id: number }> {
  try {
    return await storeMessage(paymentId, sender, body, action, now);
  } catch (error) {
    if (error instanceof ChatError) {
      await db.signedAction.update({ where: { id: action.id }, data: { body: null } });
    }
    throw error;
  }
}
