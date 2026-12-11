import { z } from "zod";
import { pubkeySchema } from "@/validators";

/** Longest plaintext a message may carry (enforced by the composer; the server only sees ciphertext). */
export const CHAT_MESSAGE_MAX_CHARS = 2000;

const hash64 = z.string().regex(/^[0-9a-f]{64}$/, "Invalid hash");

/**
 * Signed body of `POST /api/chat/[id]/messages`. `pubkey` names the signer (the route's signer
 * `chat-party` checks it is the payment's merchant, buyer or the arbiter); `prevHash` is the hash of
 * the previous message's signed action (the chat genesis for the first); `ciphertext` is the ECIES
 * envelope content (`v1:…`) and `keys` the CEK wrapped for each of the three parties.
 */
export const chatMessageSchema = z.object({
  pubkey: pubkeySchema,
  prevHash: hash64,
  ciphertext: z
    .string()
    .regex(/^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/, "Invalid ciphertext")
    .max(8000),
  keys: z
    .array(z.object({ recipientPubkey: pubkeySchema, wrappedCek: z.string().min(1).max(512) }))
    .length(3),
});
export type ChatMessageInput = z.infer<typeof chatMessageSchema>;

/** Signed body of `POST /api/chat/[id]/read`: just who is asking. */
export const chatReadSchema = z.object({ pubkey: pubkeySchema });
