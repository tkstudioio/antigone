# Dispute chat (E2E encrypted)

One chat per payment, between the **merchant**, the **buyer** and the **arbiter** (`ADMIN_PUBKEY`).
Ported from Antigone's order chat (signed messages, hash chain; the envelope is this project's own,
v2), without its admin-message, grant-admin, escrow and order concepts. **Text messages only: attachments (and the S3
storage they need) are out of scope and not implemented.** Context: [crypto.md](../crypto.md),
signed requests [auth/flows.md](../auth/flows.md).

## Who, when

- **Parties** (`partiesOf`, `src/lib/backend/query-chat.ts`): `Payment.merchantPubkey`,
  `Payment.buyerPubkey`, `ADMIN_PUBKEY`. Nobody else can write or read.
- **Writable** (`isChatWritable`) while the payment is
  - `disputed`: the watcher saw the `dispute` transaction on the indexer, so the server knows; or
  - `paid` with a reason the buyer signed (`disputeActionId`): only the buyer's word. The server
    cannot check the `txid` in it, and the watcher may not have read a real dispute yet, so the chat
    opens at once but with a small budget (below) until the status becomes `disputed`.

  Once `released`, `refunded` or `resolved` the chat is closed for writing (409) but the three
  parties can still read it. The `Chat` row is created lazily by the first message.

## Limits

Constants in `src/validators/chat.ts`, checked by `sendChatMessage` on the database (so they hold
across server instances), on top of the per-IP rate limit.

| Limit                                              | Value         | Answer |
| -------------------------------------------------- | ------------- | ------ |
| Messages per sender                                | 100           | 409    |
| Messages per sender while the payment is `paid`    | 10            | 409    |
| Messages per sender in 10 minutes                  | 20            | 429    |
| Messages per chat                                  | 300 (3 × 100) | 409    |
| Request body                                       | 10 KiB        | 413    |
| Text per message (composer; the server sees bytes) | 2,000 chars   |        |

The caps are per sender so that no party can use up the room of another. The counts are read after
the chain tail, and a message is stored only if that tail is still the last one, so concurrent sends
cannot exceed a cap. A message refused by `sendChatMessage` leaves only its hash and nonce: the body
`signedRoute` stored is cleared.

## Envelope

Format **v2** (`src/lib/crypto/message-envelope.ts`, the only place that touches these keys). For
every message the sender draws a random ephemeral secp256k1 key `e` (`E = e·G`) and a random 32-byte
content key `CEK`. With `LP(x)` = `x` prefixed by its length (u32 big endian), points as 33 compressed
bytes, `TAG = "antigone-pay:chat-envelope:v2"` and the three recipients `R1..R3` sorted bytewise:

```text
ctx        = SHA-256( LP(TAG) LP(paymentId) LP(prevHash) LP(sender) LP(E) LP(R1) LP(R2) LP(R3) )
commitment = HKDF-SHA256(ikm = CEK, salt = ctx, info = TAG "/commit",  32 bytes)
contentKey = HKDF-SHA256(ikm = CEK, salt = ctx, info = TAG "/content", 32 bytes)
ciphertext = AES-256-GCM(contentKey, random 12-byte iv, UTF-8 text, aad = ctx ‖ commitment)
wrapKey_R  = HKDF-SHA256(ikm = x(e·R), salt = ctx, info = TAG "/wrap" ‖ R, 32 bytes)
wrapped_R  = AES-256-GCM(wrapKey_R, random 12-byte iv, CEK, aad = ctx ‖ commitment ‖ R)
```

Sealed values travel as `v2:<iv>:<ciphertext ‖ tag>` (base64). The signed body is
`{ v: 2, pubkey, prevHash, ephemeralPubkey, commitment, ciphertext, keys: [{ recipientPubkey,
wrappedCek }] }` (`chatMessageSchema`).

- **Context.** `ctx` names the chat (one per payment, so the payment id is its name; the numeric
  `Chat.id` is the server's and is not trusted), the position (`prevHash`), the sender and all the
  recipients. An envelope moved to another chat, position or sender does not open.
- **One text for everybody.** AES-GCM does not commit to its key, so a sender could otherwise wrap
  different keys for different readers. The signature covers one `commitment`, one `ciphertext` and the
  three wrapped keys; a reader recomputes the commitment from the CEK it unwrapped and refuses the
  message when it differs. Two readers who both read a message therefore read the same text.
- **Every message is wrapped for all three parties, the sender included**, and a browser refuses a
  message whose recipients are not exactly the three keys it trusts.
- **Authorship is the signature, not the envelope** (the ephemeral key is anonymous): only bodies that
  `verifyChatMessages` accepted are opened.
- **Format before v2.** Static-static ECDH, no context, no commitment (`v1:` values, no `v` field). It
  is **no longer read or accepted**: the server answers 422 and a browser shows such a message as
  "written in an older format". The alpha data that used it is wiped.

## Messages are signed actions

`POST /api/chat/[paymentId]/messages` (`signedRoute`, signer `chat-party`, rate limit 20/min per IP,
10 KiB) with the signed body above. The signed path carries the payment id, so a message cannot be replayed
into another chat. `signedRoute` stores the request as a `SignedAction`; the `Message` row points at
it (`signedActionId`, unique) and holds no copy of the envelope: **the signed body is the message**, and
the only place clients read it from.

Server checks (`sendChatMessage`, `mutations-chat.ts`): payment exists (404), chat writable (409),
the envelope is wrapped for exactly the three parties (422, an unwrapped or extra key is refused),
`prevHash` is the current tail (409 `CHAT_CHAIN_CONFLICT_MESSAGE`; the unique `(chatId, prevHash)`
index decides a race, so concurrent sends cannot both extend one tail), and the [limits](#limits). The client reads the tail
fresh and retries up to three times on that 409.

## Reading

`POST /api/chat/[paymentId]/read` (signer `chat-party`, body `{ pubkey, after? }`, rate limit 60/min
per IP, `storeBody: false`). A signed POST because the buyer has no session and this repo has no signed
GETs (the proxy demands signature headers on mutating requests only). Answer `ChatReadDto`:
`{ writable, messages, hasMore }`: the messages whose id is above `after` (default 0), oldest first, at
most 50 (`CHAT_PAGE_SIZE`), each with its `SignedAction` evidence. It names no party keys on purpose.

`extendChat` (`src/lib/chat-view.ts`, shared by the hook, the tests and the e2e script) follows the
pages and appends what is new to the view the browser already verified: a poll sends the last id it
holds, and a quiet chat transfers and re-verifies nothing. It refuses ids that do not grow and a chat
longer than the caps allow. `useDisputeChat` polls every 30 s while the chat is writable and the page
visible, and not at all once it is closed. Each read leaves one hash-only `SignedAction`.

## Chain and verification (browser)

`verifyChatMessages` (`src/lib/chat-chain.ts`, isomorphic): per message, the sender must be one of
the three expected parties, the record must verify (`verifySignedAction`: author, `POST` + the
payment's path, body hash, Schnorr signature), the body must be an envelope v2 sealed for exactly the
three expected keys, the signed `pubkey` must equal the sender, and `prevHash` must equal the hash (`signedActionHash`) of the previous message's action (the payment's
`chatGenesisHash` for the first). That hash covers the whole signed body, so the chain fixes the
commitment and every wrapped key, not only the order.

The UI shows only verified messages that open, and says who is behind one that does not
(`ChatLine.blame`):

- **the server** (bad signature, foreign sender, altered body): "Unverified message, possibly tampered
  with by the server";
- **the sender** (signed, but malformed, sealed for other keys, not opening for this reader, or
  opening to another content key than the committed one): "This message was not sent properly and
  cannot be shown".

A gap shows the banner "Messages were removed or reordered by the server". Dropping the **last**
messages is not detectable.

## Whom the browser trusts

The server never chooses a recipient. `DisputeChatThread` takes the three party keys as props
(`merchant`, `buyer`, `arbiter`) from its host: the **verified contract** on the pay page and the
merchant pages; on the admin page the arbiter is the key unlocked there and the other two are the
stored columns, claimed by the gateway. `arbiter` must also equal this browser's TOFU pin
(`trustedArbiter`, [admin.md](../admin.md#the-checkout-pins-the-arbiter-key)): with no pin, or another
one, the chat is blocked. A sender wraps only for those keys, and the read answer carries none, so
there is nothing of the server's to mistake for them.

## Trust model and limits

- The server sees metadata (who, when, ciphertext sizes), never content; it can refuse service, drop
  or reorder messages (the chain check shows it), but cannot forge a message.
- The arbiter can read every message from the first one (all three keys are always wrapped): this is
  by design, the arbiter decides the dispute.
- A sender cannot make two parties read different texts, but it can still give one party a wrapped key
  that does not open. That party sees the message flagged as the sender's fault; **the others cannot
  see that it was unreadable for somebody else**. The arbiter should ask for such a message again.
- **No forward secrecy.** Every message is wrapped for all three long-term keys, its sender's included,
  so whoever obtains one of those keys (and the ciphertext) reads the whole chat. The ephemeral key
  gives each message independent wrapping keys; it does not change this.
- Text only.
- Rollback and tail truncation are not detectable; a party that never unlocked its key cannot read.

## Resource to endpoint to backend

| Resource | Hook (`src/hooks/chat.ts`)          | Endpoint                       | Backend                                 |
| -------- | ----------------------------------- | ------------------------------ | --------------------------------------- |
| Read     | `useDisputeChat` (polls 30 s)       | `POST /api/chat/[id]/read`     | `readChat` (`query-chat.ts`)            |
| Send     | `useSendChatMessage` (`postSigned`) | `POST /api/chat/[id]/messages` | `sendChatMessage` (`mutations-chat.ts`) |

Mounted by `DisputeChatThread` (`src/components/dispute-chat-thread.tsx`) on the pay page (verified
buyer key, dispute opened), the merchant payment detail (unlocked key, contract verified, dispute
opened or `disputed`) and the admin dispute detail (unlocked admin key).

## Entities

`Chat` (`paymentId` unique, cascade), `Message` (`senderPubkey` plain text: the buyer has no
`Account`; `prevHash`, unique per chat; `signedActionId` unique; `sentAt`). The envelope is in the
signed action's body only. See [data.md](../data.md).
