# Dispute chat (E2E encrypted)

One chat per payment, between the **merchant**, the **buyer** and the **arbiter** (`ADMIN_PUBKEY`).
Ported from Antigone's order chat (ECIES envelope, signed messages, hash chain), without its
admin-message, grant-admin, escrow and order concepts. **Text messages only: attachments (and the S3
storage they need) are out of scope and not implemented.** Context: [crypto.md](../crypto.md),
signed requests [auth/flows.md](../auth/flows.md).

## Who, when

- **Parties** (`partiesOf`, `src/lib/backend/query-chat.ts`): `Payment.merchantPubkey`,
  `Payment.buyerPubkey`, `ADMIN_PUBKEY`. Nobody else can write or read.
- **Writable** (`isChatWritable`) only while the payment is `paid` or `disputed` **and** a dispute
  exists (`disputeActionId` set, or status `disputed`). Once `released`, `refunded` or `resolved` the
  chat is closed for writing (409) but the three parties can still read it. The `Chat` row is created
  lazily by the first message.

## Envelope

`buildEnvelope` (`src/lib/crypto/message-envelope.ts`, `ecies.ts`): one random CEK encrypts the text
with AES-256-GCM (`ciphertext = v1:<iv>:<ct+tag>`), then the CEK is wrapped per recipient with
ECDH(secp256k1) + HKDF-SHA256 + AES-256-GCM. **Every message is wrapped for all three parties,
the sender included** (`composeChatMessage`, `src/lib/dispute-chat.ts`); a recipient unwraps with its
key and the sender's pubkey (`openChatMessage`). The server stores the ciphertext and never holds a
key: it records `wrapperPubkey = sender` itself.

## Messages are signed actions

`POST /api/chat/[paymentId]/messages` (`signedRoute`, signer `chat-party`, rate limit 20/min per IP,
16 KiB) with the signed body `{ pubkey, prevHash, ciphertext, keys[3] }` (`chatMessageSchema`,
`src/validators/chat.ts`). The signed path carries the payment id, so a message cannot be replayed
into another chat. `signedRoute` stores the request as a `SignedAction`; the `Message` row points at
it (`signedActionId`, unique). The signed body is the message: clients **read the ciphertext and their
own wrapped key from the signed body**, not from the separate columns (`Message.ciphertext`,
`MessageKey`), which exist for queries and the caller's own key lookup.

Server checks (`sendChatMessage`, `mutations-chat.ts`): payment exists (404), chat writable (409),
the envelope is wrapped for exactly the three parties (422, an unwrapped or extra key is refused),
`prevHash` is the current tail (409 `CHAT_CHAIN_CONFLICT_MESSAGE`; the unique `(chatId, prevHash)`
index decides a race, so concurrent sends cannot both extend one tail). The client reads the tail
fresh and retries up to three times on that 409.

## Reading

`POST /api/chat/[paymentId]/read` (signer `chat-party`, body `{ pubkey }`, rate limit 60/min per
IP, `storeBody: false`). A signed POST because the buyer has no session and this repo has no signed
GETs (the proxy demands signature headers on mutating requests only). Answer `ChatReadDto`:
`{ parties, writable, messages }`, messages in id order, each with its ciphertext, `SignedAction`
evidence and **only the caller's own** `MessageKey`. Every poll leaves one hash-only `SignedAction`.

## Chain and verification (browser)

`verifyChatMessages` (`src/lib/chat-chain.ts`, isomorphic): per message, the sender must be one of
the three expected parties, the record must verify (`verifySignedAction`: author, `POST` + the
payment's path, body hash, Schnorr signature, schema), the signed `pubkey` must equal the sender, and
`prevHash` must equal the hash (`signedActionHash`) of the previous message's action (the payment's
`chatGenesisHash` for the first). The UI shows only verified messages; a failing one reads
"Unverified message, possibly tampered with by the server", and a gap shows the banner "Messages were
removed or reordered by the server". Dropping the **last** messages is not detectable.

## Whom the browser trusts

The server never chooses a recipient. `DisputeChatThread` is given the merchant and buyer keys by its
host (the **verified contract** on the pay page and the merchant pages; the stored columns, claimed by the
gateway, on the admin page, which cannot verify the contract) and takes the arbiter from this
browser's TOFU pin (`trustedArbiter`, [admin.md](../admin.md#the-checkout-pins-the-arbiter-key)).
`assertChatParties` refuses to read when the parties the server reports differ, and a sender wraps
only for those keys, so **a browser never wraps for an arbiter key other than its pinned one** (no
pin or a mismatch: the chat is blocked). The admin's own key is its pin.

## Trust model and limits

- The server sees metadata (who, when, ciphertext sizes), never content; it can refuse service, drop
  or reorder messages (the chain check shows it), but cannot forge a message.
- The arbiter can read every message from the first one (all three keys are always wrapped): this is
  by design, the arbiter decides the dispute.
- Text only, 2,000 characters per message (client-enforced; the server bounds the ciphertext).
- Rollback and tail truncation are not detectable; a party that never unlocked its key cannot read.

## Resource to endpoint to backend

| Resource | Hook (`src/hooks/chat.ts`)          | Endpoint                       | Backend                                 |
| -------- | ----------------------------------- | ------------------------------ | --------------------------------------- |
| Read     | `useDisputeChat` (polls 10 s)       | `POST /api/chat/[id]/read`     | `readChat` (`query-chat.ts`)            |
| Send     | `useSendChatMessage` (`postSigned`) | `POST /api/chat/[id]/messages` | `sendChatMessage` (`mutations-chat.ts`) |

Mounted by `DisputeChatThread` (`src/components/dispute-chat-thread.tsx`) on the pay page (verified
buyer key, dispute opened), the merchant payment detail (unlocked key, contract verified, dispute
opened or `disputed`) and the admin dispute detail (unlocked admin key).

## Entities

`Chat` (`paymentId` unique, cascade), `Message` (`senderPubkey` plain text: the buyer has no
`Account`; `ciphertext` TEXT; `prevHash`, unique per chat; `signedActionId` unique), `MessageKey`
(`messageId`, `recipientPubkey`, `wrapperPubkey`, `wrappedCek`; unique per message and recipient).
See [data.md](../data.md).
