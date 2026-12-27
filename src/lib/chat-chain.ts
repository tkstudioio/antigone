import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  samePubkey,
  signedActionHash,
  verifySignedAction,
  type SignedActionRecord,
} from "@/lib/auth/verify-signed-action";
import { SIGNED_REQUEST_CLOCK_SKEW_MS, SIGNED_REQUEST_TTL_MS } from "@/lib/auth/signed-envelope";
import { chatMessageSchema, type ChatMessageInput } from "@/validators/chat";

/**
 * Per-chat hash chain over the signed dispute-chat messages (ported from Antigone). Isomorphic:
 * the server uses {@link signedActionHash} to enforce the tail on send, the browser uses everything
 * here to verify what it reads.
 *
 * Every message is a signed action whose signed body carries `prevHash` = the hash of the previous
 * message's action in the same chat, or {@link chatGenesisHash} for the first. That hash covers the
 * whole signed body (key commitment, ciphertext, wrapped keys), so the chain fixes what every
 * recipient was given, not only the order. A server that removes or reorders a message breaks the
 * link after the gap and cannot repair it: it would need the author's signature.
 * (Dropping the LAST messages breaks no link: only a browser that remembers them notices, see
 * `chat-last-seen.ts`.)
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

/** What an authentic record proves, whatever its body says. */
type Authentic = {
  /** The signer's own time of signing (`action.ts`), never the server's. */
  signedAt: number;
  /** Signed clearly earlier than a message before it: one of the two clocks was wrong, or lied. */
  backdated: boolean;
  /** Its signed `prevHash` is not the message served before it. */
  gapBefore: boolean;
};

export type ChatMessageVerification =
  | ({ status: "verified"; body: ChatMessageInput } & Authentic)
  /** Really signed by a party, but not a message this chat accepts: the sender's doing. */
  | ({ status: "refused"; reason: string } & Authentic)
  /** Not what a party signed for this chat: the server altered or invented it. */
  | { status: "tampered"; reason: string };

/** Where a chain verified so far ends, to verify what follows it. */
export type ChainEnd = {
  /** Hash of the last action, which the next message must name as its `prevHash`. */
  tailPrevHash: string;
  /** The latest signed time among the authentic messages (0 when there is none). */
  latestSignedAt: number;
};

export type ChatVerification = ChainEnd & {
  results: Map<number, ChatMessageVerification>;
  /** Some link is broken, or cannot be proven: messages may be missing, reordered or replaced. */
  hasGap: boolean;
  /** Hashes of the authentic messages, in order. */
  hashes: string[];
};

/**
 * How much earlier than a message before it an honest message can be signed. The server takes a
 * request from `SKEW` before its timestamp to `TTL` after it, and takes the messages in order.
 */
export const CHAT_CLOCK_TOLERANCE_MS = SIGNED_REQUEST_TTL_MS + SIGNED_REQUEST_CLOCK_SKEW_MS;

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

/** The body is signed but is not envelope v2: the format before it had no `v` field. */
const refusedReason = (body: unknown) =>
  typeof body === "object" && body !== null && !("v" in body)
    ? "Written in an older format that is no longer supported"
    : "The sender signed a malformed message";

/** Whether the message is sealed for exactly the three expected keys (and nobody else). */
export function sealedForParties(
  keys: ReadonlyArray<{ recipientPubkey: string }>,
  parties: readonly string[]
): boolean {
  const wanted = parties.map((k) => k.toLowerCase()).sort();
  const given = keys.map((k) => k.recipientPubkey.toLowerCase()).sort();
  return wanted.length === given.length && wanted.every((k, i) => k === given[i]);
}

/** The link an authentic body signs, read before (and whatever) the schema says about the rest. */
function signedLink(body: unknown): unknown {
  return typeof body === "object" && body !== null
    ? (body as { prevHash?: unknown }).prevHash
    : undefined;
}

/**
 * Verify every message (in the order the server returned them): authorship against the EXPECTED
 * parties, the signature, the endpoint, the signer named in the body, the recipients (exactly the
 * three parties: a sender cannot leave one out) and the unbroken chain. `after` is the end of the
 * messages already verified, when `messages` are only the ones that follow them.
 *
 * The chain is checked on EVERY record, shown or not: a refused message still has to name the one
 * before it, and a record that is not authentic proves no link at all, so it always counts as a gap.
 * Otherwise any unreadable record could stand between two histories and hide where they were joined.
 */
export function verifyChatMessages(params: {
  paymentId: string;
  parties: ChatParties;
  messages: readonly ChainMessageInput[];
  after?: ChainEnd;
}): ChatVerification {
  const { paymentId, parties, messages } = params;
  const results = new Map<number, ChatMessageVerification>();
  const allowed = partyList(parties);
  const hashes: string[] = [];
  let prev = params.after?.tailPrevHash ?? chatGenesisHash(paymentId);
  let latestSignedAt = params.after?.latestSignedAt ?? 0;
  let hasGap = false;

  for (const m of messages) {
    const tampered = (reason: string) => {
      results.set(m.id, { status: "tampered", reason });
      hasGap = true;
    };
    if (!m.action) {
      tampered("The message is not signed");
      continue;
    }
    const before = prev;
    prev = signedActionHash(m.action);
    if (!allowed.some((p) => samePubkey(p, m.senderPubkey))) {
      tampered("The sender is not a party of this chat");
      continue;
    }
    const record = verifySignedAction(m.action, {
      pubkey: m.senderPubkey,
      path: chatMessagesPath(paymentId),
    });
    // `invalid-body` comes after the signature check: the party did sign it, it just is not JSON.
    if (!record.ok && record.reason !== "invalid-body") {
      tampered(record.message);
      continue;
    }

    const raw = record.ok ? record.body : undefined;
    const signedAt = m.action.ts;
    const authentic: Authentic = {
      signedAt,
      backdated: signedAt < latestSignedAt - CHAT_CLOCK_TOLERANCE_MS,
      gapBefore: signedLink(raw) !== before,
    };
    hashes.push(prev);
    latestSignedAt = Math.max(latestSignedAt, signedAt);
    if (authentic.gapBefore) hasGap = true;

    const refused = (reason: string) =>
      results.set(m.id, { status: "refused", reason, ...authentic });
    const parsed = chatMessageSchema.safeParse(raw);
    if (!parsed.success) {
      refused(refusedReason(raw));
    } else if (!samePubkey(parsed.data.pubkey, m.senderPubkey)) {
      refused("The sender signed the message in another party's name");
    } else if (!sealedForParties(parsed.data.keys, allowed)) {
      refused("The sender did not seal this message for the merchant, buyer and arbiter");
    } else {
      results.set(m.id, { status: "verified", body: parsed.data, ...authentic });
    }
  }
  return { results, tailPrevHash: prev, latestSignedAt, hasGap, hashes };
}
