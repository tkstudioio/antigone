import { samePubkey } from "@/lib/auth/verify-signed-action";
import { derivePubkey } from "@/lib/utils";
import { partyList, type ChatParties } from "@/lib/chat-chain";
import { buildEnvelope, openEnvelope } from "@/lib/crypto/message-envelope";
import type { ChatMessageInput } from "@/validators/chat";

/**
 * Browser-side compose and open of dispute-chat messages. Pure, no network: the hooks fetch and
 * post, this decides what is safe to wrap and how to read it.
 */

/** Refused: the parties the server reports are not the ones this browser expects. */
export class ChatPartiesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatPartiesError";
  }
}

/**
 * The server's reported parties must equal what the caller already trusts: merchant and buyer from
 * the contract (or the stored dispute), the arbiter from this browser's pin. Anything else would
 * make the sender wrap its message for a key the server chose.
 */
export function assertChatParties(reported: ChatParties, expected: ChatParties): void {
  for (const role of ["merchant", "buyer", "arbiter"] as const) {
    if (!samePubkey(reported[role], expected[role])) {
      throw new ChatPartiesError(
        role === "arbiter"
          ? "The gateway reports another arbiter key than the one this browser pinned"
          : `The gateway reports another ${role} key than the one expected`
      );
    }
  }
}

/** The unsigned body of a message: the plaintext sealed for all three parties (sender included). */
export async function composeChatMessage(params: {
  privateKey: string;
  /** Merchant and buyer as the caller trusts them; `arbiter` MUST be the browser's pinned key. */
  parties: ChatParties;
  plaintext: string;
  prevHash: string;
}): Promise<ChatMessageInput> {
  const { privateKey, parties, plaintext, prevHash } = params;
  const pubkey = derivePubkey(privateKey);
  if (!partyList(parties).some((p) => samePubkey(p, pubkey))) {
    throw new ChatPartiesError("This key is not a party of this chat");
  }
  const envelope = await buildEnvelope({
    senderPrivHex: privateKey,
    senderPubHex: pubkey,
    recipientPubkeys: partyList(parties),
    plaintext,
  });
  return {
    pubkey,
    prevHash,
    ciphertext: envelope.ciphertext,
    keys: envelope.keys.map(({ recipientPubkey, wrappedCek }) => ({ recipientPubkey, wrappedCek })),
  };
}

/** Decrypt a VERIFIED message's signed body with `privateKey`; null when no key is wrapped for it. */
export async function openChatMessage(
  privateKey: string,
  body: Pick<ChatMessageInput, "pubkey" | "ciphertext" | "keys">
): Promise<string | null> {
  const own = derivePubkey(privateKey);
  const key = body.keys.find((k) => samePubkey(k.recipientPubkey, own));
  if (!key) return null;
  return openEnvelope({
    recipientPrivHex: privateKey,
    wrapperPubHex: body.pubkey,
    ciphertext: body.ciphertext,
    wrappedCek: key.wrappedCek,
  });
}
