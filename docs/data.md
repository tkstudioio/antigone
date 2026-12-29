# Data model (cross-cutting)

PostgreSQL through Prisma 7 (`prisma/schema.prisma`, client in `src/db/index.ts`, migrations in
`prisma/migrations/`). Columns are `snake_case` (`@map`), tables singular. The database holds **no
key that can move funds**: what it stores is either evidence a client re-verifies (signed actions,
contract parameters), the watcher's view of the Arkade indexer, or business data and secrets
[encrypted at rest](#encryption-at-rest).

## Rules

- **Amounts are integer satoshi**, and a price may be integer cents. `Int` columns (32-bit: the 2,000,000,000-sat cap of
  `POST /api/v1/payments`), `paidAmount` is `BigInt` (a number in the API). A price in a currency is integer
  cents (`payment.price_value`), never a sats column.
- **Anything hashed or verified is JSON TEXT, never `jsonb`**, so its bytes never change:
  `signed_action.body`, `payment.contract_params`, `payment.metadata`, `payment.txids`,
  `payment.extra_coins`, `payment.disputed_extras`, `payment.items`, `payment.refunded_items`, `payment.contract_leaves`, `payment.buyer_release_psbt`, `payment.merchant_refund_offer`,
  `webhook_event.payload`, and the compiler artifacts (`payment.artifact`, `disputed_artifact`). The artifacts pin the payment's contract version (`contractVersionOf`, reported as `contractVersion` in the checkout view and merchant/admin details); every released version is kept in `contracts/archive/` so older payments stay verifiable ([contract.md](contract.md#contract-versions)).
- **Evidence, not trust.** A value a client must trust is published with the signed request that
  set it (`SignedAction`) and re-verified in the browser ([crypto.md](crypto.md)); the plain columns
  next to it are for display and queries only.
- **Compare-and-set** (`updateMany where { id, status, … }`) for every status move and every write
  two jobs could race on ([lifecycle.md](lifecycle.md)); unique constraints decide races
  (idempotency keys, signed-action nonces, delivery attempts).
- Times are `timestamp(6)` without zone, written as UTC by Prisma.

## Tables

| Model (table)                          | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Docs                                                                                 |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `Account` (`account`)                  | `pubkey` (PK, compressed hex), `username`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | [auth.md](auth.md)                                                                   |
| `Challenge` (`challenge`)              | login challenges by `nonce` (30 s, single use)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | [auth/flows.md](auth/flows.md)                                                       |
| `SignedAction` (`signed_action`)       | every signed mutation: `pubkey`, `audience` (the origin it was signed for, empty before envelope v3), `method`, `path`, `ts`, `nonce` (unique: the anti-replay store), `body_sha256`, `body` (text, null when not stored), `signature`                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | [auth/flows.md](auth/flows.md), [crypto.md](crypto.md)                               |
| `SignedNonce` (`signed_nonce`)         | nonces of signed reads, `expires_at`: refuses replays while a request is fresh, pruned by later reads                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | [auth/flows.md](auth/flows.md)                                                       |
| `Merchant` (`merchant`)                | `display_name`, `payout_address`, `webhook_url`, `webhook_secret_enc` (AES-GCM, [bound to the row](#secrets)), `webhook_failures` / `webhook_paused_until` / `webhook_responsive` (what deliveries said about the endpoint, [webhooks.md](merchant/webhooks.md#fairness-and-backoff)), `settings_action_id` / `webhook_action_id` (the signed PUTs that set them), `default_link_ttl_minutes` + `default_link_ttl_action_id` (default payment link lifetime and the signed PUT of the new-payment defaults), `default_success_url` / `default_cancel_url` (default return URLs, same PUT), `default_currency` (currency of new payments, null = sats; same PUT, which may leave it unchanged), `suspended_at` | [merchant.md](merchant.md)                                                           |
| `ApiKey` (`api_key`)                   | `prefix` (unique lookup handle), `hash` (encrypted sha256 of the merchant's key and the secret, never the secret), `name`, `last_used_at`, `revoked_at`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | [merchant.md](merchant.md#api-keys)                                                  |
| `Setting` (`setting`)                  | one row (`id = 1`): `fee_bps`, `fee_address_action_id` (the arbiter-signed fee settings)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | [admin.md](admin.md)                                                                 |
| `Payment` (`payment`)                  | below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | [merchant.md](merchant.md), [checkout.md](checkout.md), [lifecycle.md](lifecycle.md) |
| `WebhookEvent` (`webhook_event`)       | the outbox: one row per status change, written in the transaction of the change; `sequence` (1, 2, … per payment, unique), `payload` (exact JSON sent; null while held), `facts` (of a held event), `status`, `attempts`, `next_attempt_at` (also the delivery claim)                                                                                                                                                                                                                                                                                                                                                                                                                                         | [merchant/webhooks.md](merchant/webhooks.md)                                         |
| `Chat` / `Message` (`chat`, `message`) | the dispute chat of a payment: one `Chat` per payment (created by its first message), `Message` = sender pubkey (plain text, not an `Account` FK: the buyer has none), `prev_hash` (unique per chat: the linear hash chain), `signed_action_id` (unique), `sent_at`. The encrypted envelope is only in the signed action's `body`. At most 300 messages per chat, text only                                                                                                                                                                                                                                                                                                                                   | [crypto/chat.md](crypto/chat.md)                                                     |
| `SpendAttempt` (`spend_attempt`)       | the jobs' bookkeeping, one row per keyless spend they attempted (`action` + `coin`): `payment_id`, `last_attempt_at` (the least recent is retried first), `failures` in a row (flag `spend_failing`); pruned after 30 days                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | [lifecycle.md](lifecycle.md)                                                         |
| `WebhookDelivery` (`webhook_delivery`) | one row per attempt (unique per event and attempt): HTTP status or error, never the response body                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | [merchant/webhooks.md](merchant/webhooks.md)                                         |
| `OracleQuote` (`oracle_quote`)         | DIA's latest signed price per `symbol` (`quote`, JSON text, null until a read succeeds), `claimed_at`, the last time an instance took the right to read DIA (at most once every 10 s), and `failed`, set when that read brought nothing, so waiting instances stop. Public data, verified before it is stored and after it is loaded; the server uses a quote at most 60 s old                                                                                                                                                                                                                                                                                                                                | [ddos.md](ddos.md#4-budgets-on-each-request)                                         |
| `RateLimit` (`rate_limit`)             | one request budget: `key` (sha256 of bucket and client), `count`, `reset_at`; pruned once ended                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | [ddos.md](ddos.md)                                                                   |

## `Payment`

Everything frozen at creation is covered by `terms_mac` ([sealed payments](#sealed-payments)): an update of
those columns throws (`amount` and `fee` of a [priced payment](#priced-payments) are written once more, by its
registration). Created by `POST /api/v1/payments` (status `created`), completed by the buyer's registration, then
written only by the watcher. Grouped by who writes it:

| Written by            | Columns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Creation              | `id` (`pay_` + 32 hex), `merchant_pubkey`, `reference`, `nonce` (32 random bytes, a `paymentRef` input), `amount`, `fee` (null on a priced payment), `currency` + `price_value`, `fee_bps`, `fee_action_id` (frozen fee settings), `description`, `items` (JSON `[{ name, unitPrice, quantity }]`, the line items whose total is `amount`; null without items; display data like `description`, [merchant.md](merchant.md#line-items)), `metadata`, `success_url`, `cancel_url` (null for dashboard payments without return URLs), `expires_at` (the link deadline; at registration the pay deadline), `artifact`, `disputed_artifact`, `idempotency_key` + `request_hash` (unique per merchant), `reference_index` (the search), `terms_mac` (the seal)                                                                                                                                                                                                                                            |
| Buyer registration    | of a priced payment `amount`, `fee`, `rate`, `quote_mac` (together); `status = awaiting_payment`, `buyer_pubkey`, `buyer_mac` (its seal), `buyer_refund_address`, `buyer_action_id`, `payout_action_id` (the merchant's signed payout settings the contract pays, frozen), `contract_address`, `contract_params`, `dispute_script`, `contract_leaves`, `claim_at`, `arbitrate_by`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Buyer release         | `buyer_release_psbt` (JSON `{ psbt, checkpoints }`, legacy: the buyer's one-round release signatures, only for payments on a contract version whose `release` needs the merchant; [checkout.md](checkout.md#after-payment))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Watcher (tick/sync)   | `status`, `paid_at`, `paid_amount`, `coin_outpoint`, `extra_coins`, `disputed_extras` (JSON `["txid:vout"]`, other coins the buyer disputed; not in the API; [lifecycle.md](lifecycle.md#disputed-extras)), `vtxo_expires_at`, `last_renewed_at`, `settled_at`, `verdict`, `refunded_amount` (sats the buyer received on `refunded`: the coin, or the buyer's leg of a partial refund), `refunded_items` (JSON `[{ index, amount }]`, or `[{ index, value }]` in cents on a priced payment: which lines that refund gave back, written with `refunded_amount` only when it adds up to it), `txids`, `flag` (`flags`); the jobs' bookkeeping, in raw SQL so that `updated_at` does not move: `last_synced_at` (last sync that read the coins), `watched_at` (the tick's queue), `sync_claimed_at` (the public sync's interval), `read_failures` (ticks in a row that could not read it whole), `coin_due_at` (when a coin next needs a job; [lifecycle.md](lifecycle.md#which-payments-a-run-takes)) |
| Merchant refund offer | `merchant_refund_offer` (JSON `{ merchantShare, psbt, checkpoints, items? }`, the merchant's one-round half of a partial refund, with its optional per-item breakdown; dropped when the coin moves; [merchant.md](merchant.md#partial-refund))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Buyer dispute         | `dispute_reason`, `dispute_action_id` (the buyer's signed `POST /api/pay/[id]/dispute`, first reason only; [checkout.md](checkout.md#after-payment))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Arbiter verdict       | `verdict_action_id` (the arbiter's signed `POST /api/admin/disputes/[id]/verdict`, first only; [admin.md](admin.md#verdict-split-signed-in-the-browser))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

Statuses and transitions: [lifecycle.md](lifecycle.md#statuses-and-transitions). Indexes:
`(merchant_pubkey, created_at)` (dashboard list), `(merchant_pubkey, reference_index)` (its search), `(merchant_pubkey, status)` (the cap of open links), `status` (the tick's watch list), `(status, expires_at)`
(the tick's expiry pass, oldest deadline first), and partial ones for the jobs' selections, one per branch of the watch list (settled payments are most of the table): `coin_due_at` where set, `arbitrate_by` of the expired, expired with a coin, with extra coins, with other disputed coins, `vtxo_expires_at` of those with a coin. One more serves the tick's late rates: priced, flagged and without `late_rate` ([lifecycle.md](lifecycle.md#statuses-and-transitions)).

### Priced payments

A payment is asked in sats, or priced in a currency. The check constraint `payment_price_shape` (written in its
migration: Prisma does not model it) allows exactly two shapes:

| Shape  | `currency`     | `price_value` | `amount`, `fee`, `rate`, `quote_mac`                            |
| ------ | -------------- | ------------- | --------------------------------------------------------------- |
| Sats   | null           | null          | `amount` and `fee` set                                          |
| Priced | `USD` or `EUR` | set (cents)   | all null until the buyer registers, then all set, in one update |

`rate` is JSON text (the signed quotes, `src/lib/rate/`), a plain column like the amounts. `late_rate` (JSON
text) is for display and decides nothing; no status transition reads either of them.
`merchant.default_currency` is the currency of new payments, null = sats. Code that needs sats of a payment with a
contract takes them from the contract's parameters or from `sealedAmounts`, which refuses a row without them.

## Retention

Deleted by `GET /api/internal/prune` ([lifecycle.md](lifecycle.md#the-prune-job)): ended
`rate_limit` rows, expired challenges, and `signed_action` rows that are **not evidence**. A signed
row goes only when all of these hold (`pruneSignedActions`, `mutations-prune.ts`):

- it is a `POST` on a path of `PRUNABLE_SIGNED_PATHS`: register, chat read, payment reads and cancel,
  API key create and revoke, webhook secret rotation, merchant suspension, and `/api/pay/<id>/contract`
  and `/dispute` (only refused attempts: the accepted ones are referenced);
- no column refers to it (all ten foreign keys are checked, and a test fails when one is added);
- it is older than `SIGNED_ACTION_RETENTION_DAYS` (default 90, at least 1).

Everything else is kept for ever, including what nothing refers to any more: every settings `PUT`
(the merchant detail lists past payout settings, [merchant.md](merchant.md#payments-dashboard)),
release, refund offer, payment creation, verdicts and chat messages. A new signed path is kept until
someone lists it. `webhook_event` rows are kept too: `payment.disputed` is the only record that a settled payment
was disputed ([admin.md](admin.md#disputes-read-only)).

## Connections

One pool per server instance (`src/db/pool-config.ts`):

| Variable                        | Default | Meaning                                                                 |
| ------------------------------- | ------- | ----------------------------------------------------------------------- |
| `DATABASE_POOL_MAX`             | 10      | connections at most                                                     |
| `DATABASE_CONNECT_TIMEOUT_MS`   | 10000   | waiting for a connection                                                |
| `DATABASE_IDLE_TIMEOUT_MS`      | 30000   | idle connections are closed after this                                  |
| `DATABASE_QUERY_TIMEOUT_MS`     | 15000   | the client gives up on a query                                          |
| `DATABASE_STATEMENT_TIMEOUT_MS` | unset   | the server cancels it: a startup parameter, **direct connections only** |

A transaction pooler (PgBouncer, Neon's pooled URL) refuses the `statement_timeout` startup
parameter and then every connection fails: with one, set the timeout on the database role instead
(`ALTER ROLE <role> SET statement_timeout = '15s'`).

## Encryption at rest

**What it is for.** The application holds the key, so this protects against a leak of the database
**alone** (a dump, a backup, a replica, an SQL injection). It does nothing against whoever controls the
application server or reads its environment, and it is not end-to-end encryption.

The extension of the Prisma client in `src/db/sealed-columns.ts` encrypts these columns on every write and
decrypts the ones a query names in its `select`, or, of a whole row, the fields the code reads. So a list or the
tick must `select` only what it needs, and then decrypts nothing else:

| Table           | Encrypted columns                                                                                                       | Bound to                    |
| --------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `account`       | `username`                                                                                                              | `pubkey`                    |
| `merchant`      | `display_name`, `webhook_url`, `default_success_url`, `default_cancel_url`                                              | `pubkey`                    |
| `api_key`       | `hash`                                                                                                                  | `merchant_pubkey`, `prefix` |
| `payment`       | `nonce`, `description`, `items`, `metadata`, `reference`, `success_url`, `cancel_url`, `request_hash`, `dispute_reason` | `merchant_pubkey`, `id`     |
| `signed_action` | `body`, on every path, byte for byte the signed text                                                                    | `pubkey`, `path`, `nonce`   |
| `webhook_event` | `payload`                                                                                                               | `payment_id`, `id`          |

The binding includes the **owner**, so a row made to belong to somebody else does not open for them. It says where
a value belongs, not when: an older value of the same row and column can be put back.

Rules for code:

- Use `db`, or `lenientDb` for reads that **show** things: there a value that does not open reads as `[unreadable]`
  and is logged, so one bad row does not take a list, a page or a sign-in down. Check what you act on (a seal, a
  signature): the placeholder matches neither. `rawDb` reads ciphertext and stores plaintext: only
  `secrets:reencrypt`, the start check and tests (ESLint refuses the name elsewhere).
- A write of a listed column names its one row by every column above in `data` (create) or `where` (update), those
  columns are never updated, and nested writes are not allowed: all throw otherwise.
- **Nothing encrypted may stand between money and its record.** A status transition never depends on a listed
  column ([held events](merchant/webhooks.md)).
- An id that points at a `signed_action` is not trusted: return the action through `actionOf` or a verifier.
- A listed column cannot be filtered or sorted on, in Prisma or raw SQL.
- A new column with business text goes in `SEALED_MODELS`. After every db test file `src/test/db-setup.ts`
  fails on plaintext in a listed column, and `sealed-columns.db.test.ts` looks for its marker texts in every
  text column of the database.

**Plain on purpose:** amounts (the price and its rate included), statuses and dates (the database filters and sorts on them); keys, addresses,
contract parameters, scripts, PSBTs, txids, `refunded_items` and `webhook_event.facts` (the tick reads them, and they are on the
network or hold no text); `idempotency_key` (unique constraint and lookup); `signed_action`'s envelope;
`webhook_delivery.error` (fixed codes); `api_key.name`. So a dump still shows how much each public key sold and
when. `signed_action.body_sha256` and the signatures commit to the plaintext, so a **guess** of a short
body can be confirmed.

**Search by reference.** `reference_index` is an HMAC of the reference (NFKC, trimmed, lower case), keyed per
merchant: it finds the whole reference only. Descriptions cannot be searched.

**Failures.** A value that does not open (changed, moved to another row or owner, or a missing key) throws
`AtRestError`, which names table, column and row, never the value. Plaintext in a listed column is refused
the same way. A
production server refuses to start without a usable `AT_REST_KEY`, or with one that opens none of the oldest
accounts (`src/instrumentation.ts`, `src/db/canary.ts`). If it runs with the wrong key all the same, statuses and coins are
still recorded and the webhook events are held. The tick answers how many (`unreadable`): above 0 somebody must look.
**Losing the key loses these columns**: back it up apart from the database.

### Sealed payments

`payment.terms_mac` is an HMAC, with a key derived from `AT_REST_KEY`, of what is frozen at creation: id,
merchant key, amount, fee, fee rate and signed fee settings, nonce, description, items, reference and return URLs
(`src/lib/crypto/payment-seal.ts`). `assertPaymentTerms` checks it before the checkout view is served, a buyer
registers or a payment is returned to its merchant (each of which could hand out a link), so somebody who can
only write to the database cannot repoint an open payment to another merchant: the answer is 409. A missing
seal, or a term that does not open, counts as a wrong one. The payments list and the wallet lookup check it too and
mark the row (`altered`) instead of failing. Webhook events are built and sent only from sealed terms.

Of a priced payment `terms_mac` covers the currency and the price, and writes `amount` and `fee` as null whatever
the row holds, so registration leaves it as it is. What registration wrote is under `payment.quote_mac`, an HMAC of
id, `amount`, `fee` and `rate`: wherever the terms seal is checked, a registered priced payment (one with a
`buyer_pubkey` or a `contract_address`) must pass both, also when the four columns were cleared together, and a row
with only some of them is refused. The one update the client allows on those four columns writes them all, on
`where: { status: "created", currency: { not: null } }`, and moves the status away from `created`. A sats payment's seal text is what it was before prices
existed. A priced row without a `terms_mac` is never accepted, also while `AT_REST_ALLOW_PLAINTEXT` is on, and
`secrets:reencrypt` never adopts it.

Two more digests come from the same key: `payment.buyer_mac` seals the key that registered as the buyer, and the
[payment link](checkout.md#the-payment-link)'s token is derived from the payment id. Together they decide who reads an
order without an account. A token is accepted under every key of the keyring.

**Not sealed:** `status`, `paid_at`, `paid_amount`, `expires_at` and what else the watcher writes. Whoever writes to the
database can make the API answer `paid`: integrators must verify the webhook **and** the coin
(`verifyPaymentEvent`, `verifyPaymentCoin`), never ship on the `GET` alone.

## Secrets

`AT_REST_KEY` (32 bytes, base64) encrypts webhook secrets and the columns above (`src/lib/crypto/symmetric.ts`,
AES-256-GCM). The stored value (after `enc:` in a sealed column) is base64 of `[0x02][key id, 8 bytes][iv, 12][tag, 16][ciphertext]`:

- **Bound to its place.** The GCM additional data names the table, the row (the merchant's key) and the
  field, so a ciphertext copied into another merchant's row by somebody who can write to the database
  does not decrypt there.
- **Names its key.** The key id is the start of a hash of the key. New values use `AT_REST_KEY`; older
  ones are read with the keys of `AT_REST_KEY_PREVIOUS` (comma-separated).
- **The legacy v1 format** (`[0x01][iv][tag][ciphertext]`) had neither, so it is **refused** unless
  `AT_REST_ALLOW_V1=true`, meant only for the minutes between a deploy and the re-encryption.

API keys are stored as sha256 only. No private key of any party is ever stored
server-side: merchant keys live encrypted in the merchant's browser, buyer keys in the buyer's
browser (`pay:<id>`, the receipt code stays in the record); the buyer's only other copy is the receipt code they saved, from which the key is derived.

### Rotating `AT_REST_KEY`

1. Generate a key (`openssl rand -base64 32`). Leave `AT_REST_KEY` as it is, set `AT_REST_KEY_PREVIOUS` to
   the **new** key and deploy. Nothing is written with it yet: every instance only learns to read it (the
   variable lists keys to read with, whatever their age). Skipping this step breaks reads on the instances
   of the old deployment while the next one rolls out.
2. Swap them: `AT_REST_KEY` the new key, `AT_REST_KEY_PREVIOUS` the old one. Deploy. New secrets use the
   new key, stored ones still open.
3. With the same variables and the database's `DATABASE_URL`, run `pnpm secrets:reencrypt` (a dry run that
   prints counts), then `pnpm secrets:reencrypt --apply`. On a database that is not on localhost both
   also need `--allow-remote-db`. It is safe to run again, and while the gateway runs.
   It covers the webhook secrets, the sealed columns, the reference index and the payment seals.
4. When it reports everything as current, remove `AT_REST_KEY_PREVIOUS` and deploy, but not before 30 days after
   step 2: the links of payments made with the old key carry its token, and 30 days is the longest a link lives.
   After that a buyer still opens the receipt with the browser that paid or with the receipt code.

It exits 1 and lists the rows when something needs a person: `unreadable` (no key opens it in its place),
`plaintext` (a value never encrypted, or a payment without a seal) and `altered` (a payment that is not the one
sealed at creation: treat it as tampering). None of them is written.

### Releasing this version

**Do not roll back once a version with the sealed columns has run**, on any database, empty or not. The previous code
would serve `enc:…` as descriptions and names, sign and send it in webhooks, and create payments without a seal, which
this version then refuses. To go back, restore the database from before the deploy as well. The same holds while the
deploy rolls out: instances of both versions must not take traffic together for longer than that takes.

API keys from before it do not work any more: every merchant makes new ones.

### Encrypting an existing database

Once, for a database from before the sealed columns (an empty one needs nothing):

1. Deploy with `AT_REST_ALLOW_PLAINTEXT=true`: new rows are encrypted and sealed, older ones still read. Do
   [not roll back](#releasing-this-version).
2. `pnpm secrets:reencrypt --adopt-plaintext` (dry run), then with `--apply`. This vouches for what the rows
   say at that moment: check the database first if you suspect it. It prints every row it adopts. A payment with encrypted terms and no
   seal is no old row: it is refused by the script and by the app.
3. When it reports no `plaintext`, remove the variable and deploy. While it is set, whoever writes to the
   database can still write plaintext.

**Leaving v1** (once, for a database from before the format above): deploy with `AT_REST_ALLOW_V1=true`, do
step 3, then remove the variable and deploy. While that first
deploy rolls out, instances of the old version cannot read a secret the new ones write. The script does not re-encrypt a v1 secret that two
merchants share (one may be a copy): it lists them, and those merchants must rotate their secret. If the
AT_REST_KEY itself may have leaked, a rotation of the key is not enough: every merchant must also rotate
its webhook secret.

## Scripts that write

`pnpm db:seed:dispute`, `pnpm secrets:reencrypt` and `scripts/backfill-verdict-split.ts --apply` refuse a `DATABASE_URL` whose
host is not `localhost`, `127.0.0.1` or `[::1]` (`assertLocalDatabase`, `src/db/local-database.ts`),
unless the run passes `--allow-remote-db` or sets `ALLOW_REMOTE_DB=true`. A tunnel to a remote
database on a local port looks local.

## Migrations

**`20261229200000_payment_price`** makes `amount` and `fee` nullable and adds the check constraint, which reads the
whole `payment` table once under a lock that blocks it: seconds on a small table. Every existing row is a sats one
and passes. A version from before it cannot read a priced payment (its `amount` is null).

**Prices in a currency** bring `20261229100000_oracle_quote` and `20261229100100_oracle_quote_failed` (the new
`oracle_quote` table), `20261229200000_payment_price` and the index `20261229300000`. `prisma migrate deploy`
applies them and an existing database needs nothing by hand (a large `payment` table: the index, below).

**Indexes on `payment`** sit in migrations of their own (`20261227600100` to `600500`, `20261228200100`, `20261228300100`, `20261229300000`). `CREATE INDEX` blocks writes while it
runs: seconds on a small table, too long on a large one. There, before deploying, run each statement by hand as
`CREATE INDEX CONCURRENTLY` (outside a transaction), then `prisma migrate resolve --applied <migration>`; the columns'
migrations (`20261227600000`, `20261228300000`, `20261229200000`) must be applied first. The partial indexes use Prisma's `partialIndexes` preview feature, so
`schema.prisma` knows them.

**`20261228300200`** marks the settled payments that may have a second disputed coin (flag `extra_coin`, or a stored
reason) with an empty `disputed_extras`, at the back of the tick's queue: the next runs read each once, then record its
coin or clear the mark. It reads the whole `payment` table once and locks only the rows it marks. A payment the
previous version settles between this migration and the end of the deploy is not marked: **run the same `UPDATE` once
more when only the new version runs**. It is safe to repeat: a payment already cleared is only read again.

Created with `prisma migrate diff --from-schema <previous schema> --to-schema prisma/schema.prisma
--script` and proven by `pnpm test:db` (a throwaway embedded Postgres on :5434 applies every
migration). The local development database (`pnpm db:start`, :5433) is never migrated by tooling;
`pnpm build` runs `prisma migrate deploy` against `DATABASE_URL`. The Prisma CLI (`prisma.config.ts`)
reads `.env.local` then `.env` (like Next) and prefers `DATABASE_URL_UNPOOLED`, so `pnpm db:migrate`
works against the database `next dev` uses; a variable already exported in the shell wins.

Index migrations use a plain `CREATE INDEX`, not `CONCURRENTLY`: writes to the table (for `payment`,
creating and updating payments) wait while the index is built. On a large table, create the index by
hand with `CREATE INDEX CONCURRENTLY` first and mark the migration as applied
(`prisma migrate resolve --applied <name>`).
