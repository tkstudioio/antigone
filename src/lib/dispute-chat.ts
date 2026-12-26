import { samePubkey } from "@/lib/auth/verify-signed-action";
import { derivePubkey } from "@/lib/utils";
import { partyList, type ChatParties } from "@/lib/chat-chain";
import {
  ENVELOPE_VERSION,
  EnvelopeError,
  openEnvelope,
  sealEnvelope,
  type EnvelopeErrorCode,
} from "@/lib/crypto/message-envelope";
import type { ChatMessageInput } from "@/validators/chat";

/**
 * Browser-side compose and open of dispute-chat messages. Pure, no network: the hooks fetch and
 * post, this decides what is safe to wrap and how to read it.
 */

/** Refused: the key in use is not one of the parties the caller trusts. */
export class ChatPartiesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatPartiesError";
  }
}

/** The unsigned body of a message: the plaintext sealed for all three parties (sender included). */
export async function composeChatMessage(params: {
  paymentId: string;
  privateKey: string;
  /** The keys the caller trusts, never the server's; `arbiter` MUST be the browser's pinned key. */
  parties: ChatParties;
  plaintext: string;
  prevHash: string;
}): Promise<ChatMessageInput> {
  const { paymentId, privateKey, parties, plaintext, prevHash } = params;
  const pubkey = derivePubkey(privateKey);
  if (!partyList(parties).some((p) => samePubkey(p, pubkey))) {
    throw new ChatPartiesError("This key is not a party of this chat");
  }
  const envelope = await sealEnvelope({
    context: { paymentId, prevHash, senderPubkey: pubkey },
    recipientPubkeys: partyList(parties),
    plaintext,
  });
  return { v: ENVELOPE_VERSION, pubkey, prevHash, ...envelope };
}

/** Why a correctly signed message cannot be read. All of these are the sender's doing. */
export const ENVELOPE_PROBLEMS: Record<EnvelopeErrorCode, string> = {
  "not-addressed": "The sender did not address this message to your key",
  "unwrap-failed": "The sender did not give your key a way to open this message",
  "commitment-mismatch":
    "The sender gave your key another content than the one the message commits to",
  "wraps-mismatch":
    "The sender did not give all three parties a way to open this message, so it is shown to nobody",
  "content-failed": "The sender signed a message that does not open",
};

export type OpenedMessage = { text: string; problem: null } | { text: null; problem: string };

/**
 * Decrypt a message with `privateKey`. `body` MUST be the signed body `verifyChatMessages` returned
 * as verified: the envelope alone does not say who wrote it.
 */
export async function openChatMessage(
  paymentId: string,
  privateKey: string,
  body: ChatMessageInput
): Promise<OpenedMessage> {
  try {
    const text = await openEnvelope({
      context: { paymentId, prevHash: body.prevHash, senderPubkey: body.pubkey },
      envelope: body,
      recipientPrivateKey: privateKey,
    });
    return { text, problem: null };
  } catch (error) {
    if (error instanceof EnvelopeError) {
      return { text: null, problem: ENVELOPE_PROBLEMS[error.code] };
    }
    throw error;
  }
}
