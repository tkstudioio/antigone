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
every message the sender draws a random 32-byte content key `CEK` and a random content iv; everything
else is derived from the `CEK`. With `LP(x)` = `x` prefixed by its length (u32 big endian), points as 33
compressed bytes, `TAG = "antigone-pay:chat-envelope:v2"`, `n` the order of secp256k1 and the three
recipients `R1..R3` sorted bytewise:

```text
base       = SHA-256( LP(TAG) LP(paymentId) LP(prevHash) LP(sender) LP(R1) LP(R2) LP(R3) )
e          = 1 + ( HKDF-SHA256(ikm = CEK, salt = base, info = TAG "/ephemeral", 48 bytes, big endian) mod (n − 1) )
E          = e·G
ctx        = SHA-256( LP(TAG) LP(paymentId) LP(prevHash) LP(sender) LP(E) LP(R1) LP(R2) LP(R3) )
commitment = HKDF-SHA256(ikm = CEK, salt = ctx, info = TAG "/commit",  32 bytes)
contentKey = HKDF-SHA256(ikm = CEK, salt = ctx, info = TAG "/content", 32 bytes)
ciphertext = AES-256-GCM(contentKey, random 12-byte iv, UTF-8 text, aad = ctx ‖ commitment)
wrapKey_R  = HKDF-SHA256(ikm = x(e·R), salt = ctx, info = TAG "/wrap" ‖ R, 32 bytes)
wrapIv_R   = HKDF-SHA256(ikm = CEK, salt = ctx, info = TAG "/wrap-iv" ‖ R, 12 bytes)
wrapped_R  = AES-256-GCM(wrapKey_R, wrapIv_R, CEK, aad = ctx ‖ commitment ‖ R)
```

A reader unwraps the `CEK` with `x(r·E)`, checks the commitment, then derives `e`, `E` and **all three**
wrapped keys again and compares them byte for byte with the ones in the message; only then does it open
the content. Any difference refuses the message.

Sealed values travel as `v2:<iv>:<ciphertext ‖ tag>` (base64). The signed body is
`{ v: 2, pubkey, prevHash, ephemeralPubkey, commitment, ciphertext, keys: [{ recipientPubkey,
wrappedCek }] }` (`chatMessageSchema`).

- **Context.** `ctx` names the chat (one per payment, so the payment id is its name; the numeric
  `Chat.id` is the server's and is not trusted), the position (`prevHash`), the sender and all the
  recipients. An envelope moved to another chat, position or sender does not open.
- **One text for everybody, or for nobody.** AES-GCM does not commit to its key, so a sender could
  otherwise wrap different keys for different readers; and a sender could give one reader a wrapped key
  that does not open. The signature covers one `commitment`, one `ciphertext` and the three wrapped
  keys, all of which every reader recomputes: if one party is given anything else, **all three** see the
  message refused, with the sender to blame.
- **Every message is wrapped for all three parties, the sender included**, and a browser refuses a
  message whose recipients are not exactly the three keys it trusts.
- **Authorship is the signature, not the envelope** (the ephemeral key is anonymous): only bodies that
  `verifyChatMessages` accepted are opened.
- **Format before v2.** Static-static ECDH, no context, no commitment (`v1:` values, no `v` field). It
  is **no longer read or accepted**: the server answers 422 and a browser shows such a message as
  "written in an older format". The alpha data that used it is wiped.

### Why it is sound

- **All or nothing.** If one reader accepts, the three wrapped keys are the ones the `CEK` gives. Another
  recipient computes the same `x(r·E) = x(e·R)`, so its wrapped key opens to the same `CEK`, passes the
  same checks and opens the same content. A sender can only make a message nobody reads.
- **Deriving `e` from the `CEK` is not circular.** The order is `CEK → e → E → ctx → everything else`;
  `base` does not contain `E`. It does mean that the `CEK` is encrypted under keys that depend on it: this
  is the usual derandomised hybrid encryption (as in the Fujisaki–Okamoto transform), sound with HKDF as
  a random oracle because the `CEK` is 256 uniform bits. Until someone evaluates HKDF on the `CEK` itself,
  `e`, the commitment, the wrap ivs and the content key are indistinguishable from independent random
  values, and finding the `CEK` from the wrapped keys means solving Diffie–Hellman on `(E, R)` or
  breaking AES-GCM. This would **not** hold for a guessable key: the `CEK` must always be random, never
  derived from the text or a passphrase.
- **Nonces.** Each AES-GCM key encrypts once. `contentKey` belongs to one random `CEK` in one context, and
  its iv is random on top: if a broken random generator repeated a `CEK` in the same context, the content,
  which nothing else determines, would still not be sealed twice under one iv. `wrapKey_R` and `wrapIv_R`
  are both functions of the `CEK`, the context and `R`, and so is what they seal: the same pair can only
  ever produce the same bytes again.
- **Nothing new is public.** `e`, the wrap keys and the ivs can be recomputed only from the `CEK`, which is
  what the three readers hold anyway.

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
most 50 (`CHAT_PAGE_SIZE`), each with its `SignedAction` evidence. It names no party keys on purpose, and
its `sentAt` is the server's unsigned word (what the rate limits count): never show it as the time of a
message.

`extendChat` (`src/lib/chat-view.ts`, shared by the hook, the tests and the e2e script) follows the
pages and appends what is new to the view the browser already verified: a poll sends the last id it
holds, and a quiet chat transfers and re-verifies nothing. It refuses ids that do not grow, `hasMore`
with an empty page, and a chat longer than the caps allow. `useDisputeChat` polls while the page is
visible: every 30 s, or every 5 minutes when the server says the chat is not writable. That is only the
server's word, so the reader never stops asking, and the page says that the gateway is not accepting
messages rather than that the payment is settled. Each read keeps only its nonce for a few minutes (`evidence: false`), no `SignedAction` row.

## Chain and verification (browser)

`verifyChatMessages` (`src/lib/chat-chain.ts`, isomorphic): per message, the sender must be one of
the three expected parties, the record must verify (`verifySignedAction`: author, `POST` + the
payment's path, body hash, Schnorr signature), the body must be an envelope v2 sealed for exactly the
three expected keys, the signed `pubkey` must equal the sender, and `prevHash` must equal the hash (`signedActionHash`) of the previous message's action (the payment's
`chatGenesisHash` for the first). That hash covers the whole signed body, so the chain fixes the
commitment and every wrapped key, not only the order.

**The link is checked on every record, shown or not.** A refused message (older format, malformed body,
sealed for other keys) is still signed, so its `prevHash` is read from the signed body before the schema
is applied, and one that is missing or different is a gap. A record that is not authentic (no action, a
bad signature, a body missing or not matching its hash) proves no link and always counts as a gap:
otherwise one unreadable record could join two different histories.

The time shown is the one the author signed (`action.ts`), or "time unknown" for a record that is not
authentic. A message signed more than 125 s (`CHAT_CLOCK_TOLERANCE_MS`: the 120 s a request lives plus
5 s of clock skew) before an earlier message of the chain is flagged: the server takes messages in
order, so honest clocks cannot produce it.

The UI shows only verified messages that open, and says who is behind one that does not
(`ChatLine.blame`):

- **the server** (bad signature, foreign sender, altered body): "Unverified message, possibly tampered
  with by the server";
- **the sender** (signed, but malformed, in another party's name, sealed for other keys, or with any
  commitment, ephemeral key or wrapped key, this reader's or not, that is not the right one): "This message was not sent properly and
  cannot be shown".

A gap shows the banner "Messages may have been removed or reordered".

**Dropped last messages.** The chain cannot show that its end was cut off. So the browser remembers the
hash of the last authentic message it saw, per payment (`localStorage`
`antigone-pay:chat-last-seen:v1:<paymentId>`, `src/lib/chat-last-seen.ts`: the hash only), and when a later
read of the chat does not contain it shows "Messages you had received are missing". The hash is read
before the request, so a newer one stored by another tab meanwhile raises no false alarm, and it is not
replaced after a rollback, so the warning returns until the message does.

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
- A sender cannot make two parties read different texts, nor leave one of them unable to read what the
  others can: all three see such a message refused.
- **No forward secrecy.** Every message is wrapped for all three long-term keys, its sender's included,
  so whoever obtains one of those keys (and the ciphertext) reads the whole chat. The ephemeral key
  gives each message independent wrapping keys; it does not change this.
- Text only.
- Dropping the last messages is noticed only by a browser that had seen them (above). It is not when the
  reader never got them, on another device, or after the browser storage was cleared; the server can also
  keep showing two parties different ends of the chat until one of them answers.
- The signed time is the author's clock: a sender and the server together can date a message within what
  the chain allows. A party that never unlocked its key cannot read.

## Resource to endpoint to backend

| Resource | Hook (`src/hooks/chat.ts`)            | Endpoint                       | Backend                                 |
| -------- | ------------------------------------- | ------------------------------ | --------------------------------------- |
| Read     | `useDisputeChat` (polls 30 s / 5 min) | `POST /api/chat/[id]/read`     | `readChat` (`query-chat.ts`)            |
| Send     | `useSendChatMessage` (`postSigned`)   | `POST /api/chat/[id]/messages` | `sendChatMessage` (`mutations-chat.ts`) |

Mounted by `DisputeChatThread` (`src/components/dispute-chat-thread.tsx`) on the pay page (verified
buyer key, dispute opened), the merchant payment detail (unlocked key, contract verified, dispute
opened or `disputed`) and the admin dispute detail (unlocked admin key).

## Entities

`Chat` (`paymentId` unique, cascade), `Message` (`senderPubkey` plain text: the buyer has no
`Account`; `prevHash`, unique per chat; `signedActionId` unique; `sentAt`). The envelope is in the
signed action's body only. See [data.md](../data.md).
