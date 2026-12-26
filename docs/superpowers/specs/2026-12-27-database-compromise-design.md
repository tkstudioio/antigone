# Database compromise: pinned payments and encrypted columns

Status: accepted, implemented on `security/wave-3-data`, **revised after an independent review**: where the
[revision](#revision-after-review) differs from the text above it, the revision holds.

Two findings of the security audit, one theme: what somebody gets who reaches the **database** but not
the running application.

| Attacker           | Has                                                     | Finding                                       |
| ------------------ | ------------------------------------------------------- | --------------------------------------------- |
| Database writer    | `UPDATE` on every table (stolen credentials, injection) | 1: repoints an unregistered payment to itself |
| Database reader    | a dump, a backup, a read replica                        | 2: reads every merchant's sales and disputes  |
| Application server | code execution, or the environment (`AT_REST_KEY`)      | out of scope for finding 2, partly for 1      |

## Finding 1: a repointed payment

A `created` payment has no contract. Whoever can write to the database changes `merchant_pubkey` to an
account of its own (same display name, its own validly signed payout settings), or `amount`. The buyer's
browser checks the contract against "the merchant this page shows", which is the same row, so everything
passes and the buyer pays the attacker.

### Options

| Option                                         | Stops a database writer              | Stops a lying server               | Links without it                                    | API-key payments |
| ---------------------------------------------- | ------------------------------------ | ---------------------------------- | --------------------------------------------------- | ---------------- |
| (a) Pin in the link's fragment                 | yes, for whoever opens the full link | yes, once the link has been issued | unprotected: old links, retyped ones, built by hand | yes              |
| (b) Merchant-signed creation in the view       | **no**, see below                    | no                                 | —                                                   | no               |
| (c) Both                                       | as (a)                               | as (a)                             | as (a)                                              | as (a)           |
| (d) Seal the row with a key the database lacks | yes, for **every** link              | no                                 | protected                                           | yes              |

(b) looks strong and is not: the buyer does not know the merchant beforehand, so it cannot know **whose**
signature to require. The attacker shows its own signed creation next to its own key. The signed body also
does not name the payment's id, which the server draws afterwards. It would prove something only to
somebody who already holds the merchant's key.

(a) alone has a hole: the server rebuilds `checkoutUrl` on every read (`GET /api/v1/payments/<id>`, the
dashboard), so a link read **after** the row was rewritten would carry a pin of the rewritten row. It also
does nothing for a link without the fragment.

### Choice: (a) + (d)

**The row is sealed** (`payment.terms_mac`): HMAC-SHA256 of everything frozen at creation (id, merchant key,
amount, fee, fee rate, description, items, reference, return URLs, nonce) with a key derived from
`AT_REST_KEY`. It is written with the row and checked before the terms are used or handed out: the
checkout view, the buyer's registration, the payment as the API and the dashboard return it (the reads that
build a link). A row that does not match, or has no seal, is refused (409).

**The link is pinned**: `checkoutUrl` = `<APP_URL>/pay/<id>#c=<32 hex>`, the first 128 bits of the SHA-256 of
the terms the buyer's page shows (id, merchant key, amount, description, items, reference, return URLs).
The page recomputes it from the view and blocks on a difference.

- 128 bits: the attacker needs a second preimage. Hex, because some scanners change the case of a whole QR.
- A hash and not the merchant's key alone (`#m=`): the key would leave the amount and the description open,
  which the same writer can change.
- No nonce in it: the id is already unique and random, and the merchant's browser, which has the terms it
  typed, can check the link it is about to show.
- A fragment is never sent to the server, so no log or referrer carries it, and it survives HTTP redirects.

| The link has                  | The page                                                                                                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a matching `c`                | goes on as before                                                                                                                                                   |
| another `c`, or a damaged one | stage `altered`: "Don't pay". Nothing is registered, no QR, no Lightning swap. If this browser already holds a verified contract with money in it, its actions stay |
| no `c`                        | goes on, with a visible line before paying: the link does not carry the order's check, so compare merchant and amount                                               |

The links without `c` are: those issued before this change, those retyped without the end, those an
integrator builds from the id, and the page printed on an old PDF. They still have the seal.

**Another device with the receipt code.** The payment page printed in the PDF carries the pin of the terms
this browser verified, so the second device checks the same order. Opened without it, the contract check
with the buyer's own key is what it was.

**The merchant's side.**

- `verifyPaymentEvent` already requires the merchant's own key and payout scripts, so an event of a
  repointed payment never passes. The merchant of a repointed payment receives no event at all: it finds out
  by its own read answering 404 or 409.
- The New payment dialog checks the link before showing it (own key, typed amount and description) and
  says so when the payment is gone or altered, instead of "Waiting for the customer" for ever.

### Not protected

- A compromised **server** at the time of creation: it hands out whatever link it likes. The merchant's
  dashboard notices (it checks the link with its own key); an API integrator does not.
- Somebody who changes the link itself on its way to the buyer.
- A database writer can still delete rows, block payments, or point a merchant at one of its own older
  signed settings (the known rollback limit).
- Whoever has `AT_REST_KEY` as well can reseal a row. The pin of a link already sent still catches it.

## Finding 2: plaintext business data

**Threat model.** The application holds the key (`AT_REST_KEY`), so this protects against a leak of the
database **alone**: backup, replica, SQL injection, a hosting snapshot. It does nothing against whoever
controls the application server or reads its environment, and it is not end-to-end encryption.

### Where

A Prisma client extension (`src/db/sealed-columns.ts`), on the only client the app uses:

- **writes**: each listed column is encrypted before the query leaves the process. A write it cannot bind to
  one row, and a nested write, throw;
- **reads**: decrypted are the columns a query names in its `select`, nested ones included, and of a whole
  row only the fields the code reads. The payments list selects what it shows, and the tick's watch rows
  select no listed column.

The alternative, encrypting in each `mutations-*` and decrypting in each `query-*`, was rejected: about forty
call sites, and one forgotten writer is silent.

Format: `enc:` + the existing v2 value (AES-256-GCM, key id, AAD of table, row and column). A value moved to
another row or column does not decrypt. The stored **bytes** are encrypted, nothing is re-serialised, so
signed bodies still hash to `body_sha256`.

### Column by column

| Column                                                                                                 | Decision                    | Why                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------ | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payment.description`, `items`, `metadata`, `success_url`, `cancel_url`                                | encrypt                     | what was sold, to whom                                                                                                                                  |
| `payment.reference`                                                                                    | encrypt + `reference_index` | order numbers, sometimes names; needed by the search                                                                                                    |
| `payment.dispute_reason`                                                                               | encrypt                     | free text of a buyer                                                                                                                                    |
| `payment.request_hash`                                                                                 | encrypt                     | a plain SHA-256 of the request: a guessed order could be confirmed offline                                                                              |
| `merchant.display_name`, `webhook_url`, `default_success_url`, `default_cancel_url`                    | encrypt                     | who the merchant is                                                                                                                                     |
| `account.username`                                                                                     | encrypt                     | prefills the business name: plain, it would undo the line above                                                                                         |
| `signed_action.body`                                                                                   | encrypt, every path         | settings, order texts, dispute reasons. One rule, not a list of sensitive paths to maintain. Bound to the `nonce` (the id is unknown before the insert) |
| `webhook_event.payload`                                                                                | encrypt                     | the whole order again                                                                                                                                   |
| `webhook_delivery.error`                                                                               | plain                       | a fixed set of codes, never a URL or a message                                                                                                          |
| `payment.amount`, `fee`, `paid_amount`, statuses, dates                                                | plain                       | the database filters, sorts and compares them (lists, tick, expiry); amounts are also in the contract                                                   |
| `payment.contract_*`, `buyer_pubkey`, `*_address`, `txids`, outpoints, leaves, PSBTs, `refunded_items` | plain                       | the tick reads them; keys, scripts and transactions the operator's indexer shows anyway. `refunded_items` has positions and sats, no names              |
| `payment.idempotency_key`                                                                              | plain                       | unique constraint and lookup `(merchant, key)`; the docs ask for a random value                                                                         |
| `merchant.payout_address`, the `signed_action` envelope (path, hash, signature)                        | plain                       | on the network anyway; the prune job and the evidence query select on the path                                                                          |
| `api_key.name`, `hash`, `prefix`                                                                       | plain                       | the merchant's own label; a hash; the lookup handle                                                                                                     |

### Search

The dashboard matched id, reference and description with `ILIKE`, impossible on ciphertext.

| Option                                 | Search left                               | A dump shows                                     |
| -------------------------------------- | ----------------------------------------- | ------------------------------------------------ |
| reference plain, description dropped   | id and part of a reference                | every reference                                  |
| blind index of every word              | id, exact words                           | how often each word repeats, per merchant        |
| **blind index of the whole reference** | id (any part) and the **whole** reference | which payments of one merchant share a reference |

Chosen: the last. The index is an HMAC keyed per merchant over the reference, ignoring case and surrounding
spaces. **The merchant loses** searching by description and by part of a reference.

### Migration

Reads refuse a plaintext value in a listed column, and a payment without a seal: otherwise a database writer
could simply write plaintext. `AT_REST_ALLOW_PLAINTEXT=true` lifts that for the time between the deploy and
`pnpm secrets:reencrypt --adopt-plaintext --apply`. The script encrypts by compare-and-set, fills the index
and the seal, and never repairs a seal that does **not** match: it lists it. Without `--adopt-plaintext`
(every later key rotation) plaintext and missing seals are reported, not blessed. Production is an alpha that
will be wiped, so the flag is expected never to be used there.

### Not protected

- Amounts, dates, statuses, public keys and addresses: turnover per merchant key is still visible in a dump.
- `signed_action.body_sha256` and the signatures commit to the plaintext (clients verify them), so a
  **guess** of a short body can be confirmed offline.
- Ciphertext lengths.
- Whoever has the key, and what the application itself shows or logs.
- Losing `AT_REST_KEY` now loses these columns, not only the webhook secrets: it needs its own backup, kept
  apart from the database's.

## Revision after review

The review found two ways around the first design and several weaker points. The decisions:

### B1: a credential belongs to its owner cryptographically

`api_key.merchant_pubkey` alone said whose key a secret is, so repointing it made the victim's own server create
validly sealed payments for the attacker. Now `api_key.hash` is `sha256(tag, merchant key, secret)`, and is a
sealed column bound to the prefix and the merchant key. The hash alone would not be enough: a writer can insert
a row for a secret **it** knows, naming any merchant, and read that merchant's payments through the API. The
seal needs the server's key. Existing keys stop working: reissue them. Revoking a key also overwrites its
hash, so clearing `revoked_at` does not bring it back (restoring the old hash from a dump would: a known limit).
`PaymentDto` returns `merchantPubkey`, for integrators to compare with their own.

Looked at for the same class: `webhook_secret_enc` (bound to its row already), sessions (signed tokens, no
row), login challenges (the signature is checked against the key that logs in), `payment.buyer_pubkey` (**was**
exposed, below), `message.signed_action_id` (**was** exposed, S3).

### B2: reading an order needs a capability the database does not hold

Every payment id is in a dump, and `GET /api/pay/<id>` answered anybody with the decrypted order. The link now
carries a read token:

```
<APP_URL>/pay/<id>#c=<pin, 32 hex>.<token, 32 hex>
token = first 128 bits of HMAC-SHA256(key derived from AT_REST_KEY for "payment-access", payment id)
```

| Who asks                                                     | Gets                                                                     |
| ------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `GET /api/pay/<id>` with `x-payment-access: <token>`         | the full view                                                            |
| `POST /api/pay/<id>/read`, signed by the payment's buyer key | the full view (a returning buyer, a second device with the receipt code) |
| `GET /api/pay/<id>` with neither                             | id, status, amount, expiry and the merchant's name                       |
| `POST /api/pay/<id>/contract` without the token              | 403                                                                      |

- Registering needs the token too. Otherwise a dump reader registers itself as the buyer of an open link and
  reads the order with its own buyer key.
- The buyer key that may read is sealed (`payment.buyer_mac`). Otherwise a writer puts its own key in
  `buyer_pubkey` and asks.
- The same for the refund offer: `GET` with the token, or `POST …/refund-offer/read` signed by the buyer.
- The token travels in a header, never in a URL. The browser keeps the link's pin and token in its `pay:<id>`
  record, so a reload without the fragment works.
- **A link without the pin no longer pays.** The page cannot check the order, so it says that the link is
  incomplete. This replaces the warning of the first design. A registered payment still opens with the
  receipt code.
- `payment.nonce` is encrypted. `paymentRef` is in the plain `contract_params`, and with a plain nonce a short
  reference is found by trying. Nothing in the tick reads the nonce.
- Rotating `AT_REST_KEY` changes the tokens: the previous key must stay readable for the longest link
  lifetime (30 days). Later, buyers still open their receipts with their key.

### S2: nothing encrypted stands between a coin and its record

A transition commits the status and the coin whatever the encrypted columns say. The webhook event is built in
the same transaction when the order opens, as before; when it does not, the event is stored **held**: no
payload, and `facts`, the part of it that is not encrypted anywhere (status, amounts received, contract,
txids), as of the change. The delivery run builds and seals the payload once the order opens, and sends it. The
tick reports how many events are held. A production server opens a stored value at start and refuses to run
with a key that opens none.

### S3: the owner is part of the binding

A ciphertext bound to its row only still opens for whoever the row is made to belong to. The additional data now
names the owner too: the merchant key for `payment` and `api_key`, the payment for `webhook_event`, the signer and the
path for `signed_action`. The seal of the terms covers `fee_action_id`. (`artifact` needs no seal: another one
gives another address, which every client refuses. `metadata` is never returned.) A signed action is returned
only where it is what the place says: fee and payout actions must verify, settings, dispute, verdict and chat
actions must have the expected signer and path. The payments list and the wallet lookup check the seal and
mark the row.

### The rest

- S4: text with a lone surrogate is refused by the validators and made well-formed before sealing.
- S5: reads for display use a client that puts a placeholder where a value does not open, and logs the place.
  One bad row does not take down a list, the disputes page or a sign-in.
- S6: an event is built only from terms that match their seal. Otherwise the status is recorded, the event held,
  and the payment flagged `altered`.
- S7: a sealed column that does not open counts as altered terms (409).

### Also not protected

- `status`, `paid_at`, `paid_amount`, `expires_at` and the watcher's other columns are not sealed. A writer can make
  the API answer `paid`. Integrators must rely on `verifyPaymentEvent` **and** `verifyPaymentCoin`, not on the
  `GET` alone.
- After a row is altered or deleted, a buyer who has only the receipt code on another device cannot act: the
  contract is not there. The browser that paid keeps its own copy, and so does the receipt PDF.
- A writer can restore an older version of a whole row (a revoked API key, an older dispute reason): the
  bindings say where a value belongs, not when.
