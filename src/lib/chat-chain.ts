import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  samePubkey,
  signedActionHash,
  verifySignedAction,
  type SignedActionRecord,
} from "@/lib/auth/verify-signed-action";
import { chatMessageSchema, type ChatMessageInput } from "@/validators/chat";

/**
 * Per-chat hash chain over the signed dispute-chat messages (ported from Antigone). Isomorphic:
 * the server uses {@link signedActionHash} to enforce the tail on send, the browser uses everything
 * here to verify what it reads.
 *
 * Every message is a signed action whose signed body carries `prevHash` = the hash of the previous
 * message's action in the same chat, or {@link chatGenesisHash} for the first. A server that removes
 * or reorders a message breaks the link after the gap and cannot repair it: it would need the
 * author's signature. (Dropping the LAST messages is not detectable: nothing follows them.)
 */

/** Error text of the 409 for a stale `prevHash`: the client refetches and signs again. */
export const CHAT_CHAIN_CONFLICT_MESSAGE =
  "The conversation changed: reload it and send the message again";

/** The route a message is signed for; the payment id in the path binds it to one chat. */
export const chatMessagesPath = (paymentId: string) => `/api/chat/${paymentId}/messages`;

/** The `prevHash` of the first message of a chat; binds the chain to the payment. */
export function chatGenesisHash(paymentId: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(`antigone-pay:chat-genesis:v1:${paymentId}`)));
}

/** The three keys that may write and read a payment's chat. */
export type ChatParties = { merchant: string; buyer: string; arbiter: string };

export const partyList = (p: ChatParties) => [p.merchant, p.buyer, p.arbiter];

/** The message as the verifier needs it (a subset of the API `ChatMessageDto`). */
export type ChainMessageInput = {
  id: number;
  senderPubkey: string;
  action: SignedActionRecord | null;
};

export type ChatMessageVerification =
  | { status: "verified"; body: ChatMessageInput; gapBefore: boolean }
  | { status: "tampered"; reason: string };

export type ChatVerification = {
  results: Map<number, ChatMessageVerification>;
  /** `prevHash` the next message must carry (hash of the last signed action). */
  tailPrevHash: string;
  hasGap: boolean;
};

/** The `prevHash` for the next message: the last message that carries an action, or the genesis. */
export function nextPrevHash(
  paymentId: string,
  messages: ReadonlyArray<Pick<ChainMessageInput, "action">>
): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const action = messages[i]!.action;
    if (action) return signedActionHash(action);
  }
  return chatGenesisHash(paymentId);
}

/**
 * Verify every message (in the order the server returned them): authorship against the EXPECTED
 * parties, the signature, the endpoint, the signer named in the body, and the unbroken chain.
 */
export function verifyChatMessages(params: {
  paymentId: string;
  parties: ChatParties;
  messages: readonly ChainMessageInput[];
}): ChatVerification {
  const { paymentId, parties, messages } = params;
  const results = new Map<number, ChatMessageVerification>();
  const allowed = partyList(parties);
  let prev = chatGenesisHash(paymentId);
  let hasGap = false;

  for (const m of messages) {
    if (!m.action) {
      results.set(m.id, { status: "tampered", reason: "The message is not signed" });
      continue;
    }
    const actionHash = signedActionHash(m.action);
    const sender = m.senderPubkey;
    const verified = allowed.some((p) => samePubkey(p, sender))
      ? verifySignedAction(
          m.action,
          { pubkey: sender, path: chatMessagesPath(paymentId) },
          chatMessageSchema
        )
      : null;

    if (!verified) {
      results.set(m.id, { status: "tampered", reason: "The sender is not a party of this chat" });
    } else if (!verified.ok) {
      results.set(m.id, { status: "tampered", reason: verified.message });
    } else if (!samePubkey(verified.body.pubkey, sender)) {
      results.set(m.id, { status: "tampered", reason: "The signed sender does not match" });
    } else {
      const gapBefore = verified.body.prevHash !== prev;
      if (gapBefore) hasGap = true;
      results.set(m.id, { status: "verified", body: verified.body, gapBefore });
    }
    prev = actionHash;
  }
  return { results, tailPrevHash: prev, hasGap };
}
