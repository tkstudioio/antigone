import { z } from "zod";
import { pubkeySchema } from "@/validators";

/** Longest plaintext a message may carry (enforced by the composer; the server only sees ciphertext). */
export const CHAT_MESSAGE_MAX_CHARS = 2000;

/** Messages one `POST /api/chat/[id]/read` returns at most; the reader follows `after`. */
export const CHAT_PAGE_SIZE = 50;

/**
 * Limits of one chat, checked on the database (so they hold across server instances). The caps are
 * per sender: no party can use up another's room, and three parties bound the whole chat.
 */
export const CHAT_MAX_MESSAGES_PER_SENDER = 100;
export const CHAT_MAX_MESSAGES = 3 * CHAT_MAX_MESSAGES_PER_SENDER;
/** Per sender while the dispute is only the buyer's word (payment still `paid`). */
export const CHAT_MAX_UNCONFIRMED_PER_SENDER = 10;
export const CHAT_WINDOW_MS = 10 * 60_000;
export const CHAT_MAX_PER_WINDOW = 20;

const hash64 = z.string().regex(/^[0-9a-f]{64}$/, "Invalid hash");
const BASE64 = "[A-Za-z0-9+/]+={0,2}";
/** `v2:<12-byte iv>:<ciphertext+tag>`. */
const sealed = (max: number) =>
  z
    .string()
    .max(max)
    .regex(new RegExp(`^v2:[A-Za-z0-9+/]{16}:${BASE64}$`), "Invalid ciphertext");

/** A sealed 2,000-character text: at most 3 UTF-8 bytes per UTF-16 unit, plus the tag, base64. */
const CIPHERTEXT_MAX = 20 + 4 * Math.ceil((CHAT_MESSAGE_MAX_CHARS * 3 + 16) / 3);
/** A sealed 32-byte key is always this long. */
const WRAPPED_CEK_MAX = 20 + 4 * Math.ceil((32 + 16) / 3);

/**
 * Signed body of `POST /api/chat/[id]/messages`: envelope v2 (`src/lib/crypto/message-envelope.ts`).
 * `pubkey` names the signer (the route's signer `chat-party` checks it is the payment's merchant,
 * buyer or the arbiter); `prevHash` is the hash of the previous message's signed action (the chat
 * genesis for the first); `commitment` binds the one content key every recipient must find in `keys`.
 */
export const chatMessageSchema = z.object({
  v: z.literal(2),
  pubkey: pubkeySchema,
  prevHash: hash64,
  ephemeralPubkey: pubkeySchema,
  commitment: hash64,
  ciphertext: sealed(CIPHERTEXT_MAX),
  keys: z
    .array(z.object({ recipientPubkey: pubkeySchema, wrappedCek: sealed(WRAPPED_CEK_MAX) }))
    .length(3),
});
export type ChatMessageInput = z.infer<typeof chatMessageSchema>;

/**
 * Signed body of `POST /api/chat/[id]/read`: who is asking, and the id of the last message they
 * already have (`after`, 0 or absent for the beginning).
 */
export const chatReadSchema = z.object({
  pubkey: pubkeySchema,
  after: z.number().int().min(0).max(2_147_483_647).default(0),
});
