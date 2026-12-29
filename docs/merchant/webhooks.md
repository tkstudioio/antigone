# Webhooks — payment events, signature, retries, verification

When one of your payments changes status, the gateway `POST`s a signed JSON event to the webhook URL
you set on the **Webhooks** page (spec 7.4). Do not trust the event because it is signed: the
signature only proves that somebody holding the webhook secret sent it. Verify the contract it
describes as well ([below](#verify-an-event-verifypaymentevent)), then
[read the coin](#check-the-coin) from the Arkade indexer before you ship.

## Events

| Type               | Sent when the payment becomes                                                                                                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payment.paid`     | `paid`: a coin carrying the whole `amount` arrived at the contract address (on time or late), with no Arkade asset and at least 12 h from its batch expiry ([why](../lifecycle.md#sound-coins)) |
| `payment.disputed` | `disputed`: the buyer opened a dispute (`dispute`)                                                                                                                                              |
| `payment.released` | `released`: paid out to you by `release` (the buyer; legacy contracts: buyer and merchant) or `claim` (after the dispute window)                                                                |
| `payment.refunded` | `refunded`: back to the buyer by your `refund`, or by `bounce` (flag `bounced`)                                                                                                                 |
| `payment.resolved` | `resolved`: the arbiter's verdict (`arbitrate`) or the deadline split (`fallback`)                                                                                                              |
| `payment.expired`  | `expired`: the checkout expired unpaid (a payment that arrives later still sends `payment.paid`)                                                                                                |

One event is **not** a status change: `payment.release_signed` (`data.status` stays `paid`) is
written by `storeBuyerRelease` in the same transaction that stores the buyer's signed release
(`POST /api/pay/[id]/release`; again on each re-sign, e.g. after a renewal): the merchant must
co-sign in the dashboard to collect before `claimAt`. **Legacy only**: it exists for payments created
before `release` became buyer-only (contract version `v1`). On the current contract version the buyer's
`release` needs no merchant signature, the gateway stores nothing and sends no such event: you receive
`payment.released` once the buyer's release is on the operator and the watcher sees it. `statusOfEvent(type)` (`sign.ts`) gives the
status every type carries, and `verifyPaymentEvent` checks `data.status` against it.

The status machine is in [../lifecycle.md](../lifecycle.md). An underpaid payment that is refunded
or claimed sends `payment.refunded` / `payment.released` without a `payment.paid` before it, and one
the buyer disputes sends `payment.disputed` the same way.

## Payload

```json
{
  "id": "evt_5f0c…(32 hex)",
  "type": "payment.paid",
  "createdAt": "2026-12-09T12:00:00.000Z",
  "data": {
    "paymentId": "pay_…",
    "sequence": 1,
    "reference": "order-42",
    "nonce": "…64 hex…",
    "status": "paid",
    "amount": 100000,
    "fee": 1000,
    "paidAmount": 100000,
    "refundAmount": null,
    "items": [],
    "refundedItems": [],
    "flags": [],
    "contractVersion": "…64 hex…",
    "contractAddress": "tark1…",
    "params": {
      "amount": 100000,
      "fee": 1000,
      "merchantPk": "02…",
      "buyerPk": "03…",
      "arbiterPk": "02…",
      "merchantScript": "5120…",
      "buyerRefundScript": "5120…",
      "feeScript": "5120…",
      "claimAt": 1800000000,
      "arbitrateBy": 1800259200,
      "renewalWindow": 86400,
      "maxRenewFee": 200,
      "paymentRef": "…64 hex…"
    },
    "txids": ["…"]
  }
}
```

- `price` and `rate` are sent only for a payment priced in a currency; a payment in sats has neither field, and
  events written before them verify as before. `price` is `{ currency: "USD" | "EUR", value }`, `value` in
  integer cents. `rate` is `{ fixedAt, quotes }`: DIA's signed quotes and the second the buyer's registration used
  them, null before it. `amount` and `fee` stay sats: they are null only in the `payment.expired` of a priced
  link nobody opened, which has a `price` and no rate. The merchant's `late` valuation (`lateRate`) is never sent.
- `sequence` numbers the events of one payment, 1, 2, 3, …, in the order the changes happened
  ([ordering](#ordering)). Absent in events written before it existed.
- `flags` are the payment's flags as of the change, on every event type. `payment.paid` contains
  `late` when the coin was created after the pay deadline: check that the price still holds before
  shipping. It is written with the status change, so the event always has it, and as flags are never
  removed every later event of that payment carries it too.
- `id` is the same on every retry of the event: deduplicate on it (delivery is at least once).
- `data.status` is the status after the change (always the type without `payment.`); `amount`,
  `fee`, `paidAmount` are integer sats
  (`paidAmount`: the value of the payment's coin, null before one was seen); `refundAmount` (integer sats,
  only set on `payment.refunded`: what the buyer received back, the whole coin for a full refund and the buyer's
  leg for a partial one, which the merchant and the buyer both signed; a value below `paidAmount` is partial;
  null on every other event, and absent in events from before partial refunds: treat absent as null); `items`
  (the payment's line items, `{ name, unitPrice, quantity }`, empty without items) and `refundedItems` (on
  `payment.refunded`: which lines went back, `{ index, amount }`, or `{ index, value }` in cents on a priced
  payment, empty otherwise; both absent in events from
  before items existed; display data, the contract knows only `amount`); `flags` as in the
  payments API ([../lifecycle.md](../lifecycle.md#flags)); `txids`: the funding coin's txid, then each
  Arkade transaction that spent the payment's coin.
- `params` are the contract's frozen constructor parameters and `contractAddress` its Arkade address.
  Both are `null` only in a `payment.expired` of a checkout the buyer never opened (no contract).
- `contractVersion` names the contract version the payment pinned at creation:
  `sha256(sha256(artifact) ‖ sha256(disputedArtifact))` (hex) over the compiler's artifact texts
  (`contractVersionOf` in `sign.ts`; the texts are `contracts/payment.artifact.json` and
  `contracts/payment_disputed.artifact.json`). After a contract upgrade, a verifier keeps the
  artifact sets it knows by version and derives each event's address with the matching one
  (`contracts/archive/` and `src/lib/contract/versions.ts` hold every released version).

### Ordering

Deliveries of one payment can arrive out of order: each event is retried on its own schedule. Keep the
highest `data.sequence` you processed per payment and ignore (with a 2xx) an event that is not above
it. The gateway numbers events instead of holding a later one back until the earlier one is
delivered, because the retry schedule spans about 15 hours: one `payment.paid` your server keeps
refusing would hide the `payment.disputed` that tells you to stop shipping. What the gateway does
guarantee is that one run never sends two events of a payment side by side, and sends those that are
due oldest first.

## Signature

Header `x-gateway-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. The
secret is the `whsec_…` value shown on the Webhooks page (encrypted at rest on the gateway; rotate it
there). `t` is the time of the attempt, so every retry has a fresh signature over the same body.
Compute the HMAC over the **raw** request body (before any JSON parsing), compare it in constant time,
and refuse a `t` more than 5 minutes from your clock.

Signing (`signWebhook(secret, body, t)` in `src/lib/webhooks/sign.ts`) and checking
(`verifyWebhookSignature(body, header, secret, toleranceSec = 300)`) live in the same file.

## Delivery and retries

- `POST` with `content-type: application/json`, a 10 s timeout for everything (name resolution
  included), **no redirects followed** (a 3xx is a failed attempt). Any 2xx is success; the connection
  is closed once the response headers (at most 16 KiB) are in: the body is never read nor stored.
- A failed attempt (non-2xx, 3xx, timeout, network error) is retried after at least **1 m, 5 m,
  30 m, 2 h, 12 h**; after the 6th failed attempt the event is `failed` and not sent again.
  Attempts go out from the tick (every 15 minutes), each at the first run after its due time: the
  1-minute retry in practice arrives about 15 minutes after the first attempt.
- Runs share the deliveries out between merchants, and leave an endpoint that keeps failing alone for
  a while ([Fairness and backoff](#fairness-and-backoff)).
- Events are sent by the gateway's periodic tick (every 15 minutes), so an event may arrive up to a
  quarter of an hour after the change.
- Without a webhook URL the events are still recorded (shown as **No endpoint**) and never sent,
  not even after you set a URL later. If you remove the URL, pending events become **No endpoint**.

### Where an event is sent

- **The signed URL.** The target is the URL in the body of the merchant's signed
  `PUT /api/merchant/webhook`, re-verified at each attempt against the merchant's key
  (`verifyMerchantWebhook`), never the `webhook_url` column next to it: somebody who can write to the
  database cannot redirect events. A URL with no valid signature fails the attempt (`url_not_signed`): saving it once on the Webhooks page fixes it. Known limit, as
  everywhere signed records are used: an **older** action the merchant really signed still verifies.
- **Public addresses only** (`src/lib/webhooks/send.ts`). The host is resolved once and refused
  (`not_public_address`) if any of its addresses is private, loopback, link-local (cloud
  metadata), carrier-grade NAT, multicast, reserved or an IPv6 form that wraps an IPv4 address. The
  socket is then pinned to the addresses that were checked, so a name that changes its answer (DNS
  rebinding) gains nothing; TLS still checks the certificate for the host name. Names are asked to the
  name servers directly (IPv4 and IPv6, at most 3 s, cancelled with the attempt), not through the
  system's `getaddrinfo`, whose few threads a handful of silent name servers could block for the whole
  process. A name that exists only in the machine's `hosts` file is therefore not found.
- **`https:` only**, with no credentials in the URL. Outside production `localhost` / `127.0.0.1` are
  accepted too, `http:` included.

### Fairness and backoff

One run is a rolling pool: a slot freed by one attempt is taken by the next at once, so nobody waits for
the slowest request (`deliverDue`, `src/lib/webhooks/deliver.ts`).

- **Turns.** Within a lane (below), next is an event of the merchant that has had the fewest attempts in
  this run, so nobody gets a second attempt before everybody had a first, however old or long their backlog is. At
  most `MERCHANT_RUN` (200) events per merchant in a run.
- **Two lanes.** An endpoint whose last answer was quick (3 s, `SLOW_ANSWER_MS`) and not a 5xx uses the
  responsive lane (20 slots, at most 5 per merchant). Everybody else, a **slow 2xx** and a **new URL**
  included, is on probation (5 slots, one per merchant), so slow endpoints only delay each other. One
  quick answer moves it back (`merchant.webhook_responsive`).
- **In a run**, an endpoint that is down is left alone after one slow failure or three quick ones in a
  row (`RUN_FAILURES`).
- **Across runs**, `merchant.webhook_failures` counts the runs in a row in which the endpoint was
  **down**: no answer (timeout, connection, TLS, DNS) or a 5xx. From the third on its **retries** are
  paused (`webhook_paused_until`) for 15, 30, 60, then at most 120 minutes. **First attempts still go
  out**: a new `payment.paid` or `payment.disputed` never waits behind a pause, and its delivery ends
  it. A pause uses up no attempt. A 4xx never pauses: the server is up and refuses that event.
- What a run learned is written by compare-and-set on the count, the signed action and the secret it was
  judged on: a new URL, a rotated secret or an overlapping run wins.
- **The gateway's own faults cost nothing.** When a secret cannot be decrypted (a missing key, a legacy
  value) nothing is sent, no attempt is used, the event stays due and the endpoint is not blamed. The run
  logs one error for the operator and counts the events as `held`.
- An event whose **payment** does not open, or is not the one created (flag `altered`), is held too, on its own: the
  merchant's other events go out. It uses no attempt and is looked at again after `HOLD_RETRY_MS` (15 minutes).
  The status change never waits for it: the row is written without `payload`, with `facts`, what the payload says
  besides the order (reference, nonce, sats, items, and a priced
  payment's price and rate), as of the change; the delivery run builds the payload once the order opens. The seal is
  checked again before every send, so a payment repointed to another merchant is not sent to it.

The **Deliveries** table on the Webhooks page lists every event of your payments, newest first:
type, payment, status (Pending, Delivered, Failed, No endpoint), attempts, the last response (HTTP
status or error) and the next attempt.

Answer **2xx to every event you have understood**, also one you have nothing to do for (a payment made at
your point of sale, an unknown `reference`). A non-2xx asks for the same event again.

## Verify an event: `verifyPaymentEvent`

> **What this does not prove.** The HMAC and the contract check together say who sent the event and that
> the contract it names would pay you. They do **not** say that anybody paid: whoever has the webhook
> secret (a leak, or a compromised gateway) can announce `payment.paid` for a real contract nobody
> funded. Only the coin proves it: [check the coin](#check-the-coin) before you ship.

The gateway holds the webhook secret, so a valid HMAC proves only that the gateway sent the event.
A compromised gateway can make an event internally consistent — build `params` with its own
payout script, then compute the matching `paymentRef` and address itself. What it cannot forge is
**your** evidence: your key and the payout addresses you set. Nor can it change, unnoticed, what
you pinned once: the arbiter key, the highest fee you accept and the gateway's timing. So the helper
requires all of them.

`verifyPaymentEvent(body, header, secret, toleranceSec = 300, options)` (`src/lib/webhooks/sign.ts`),
with **required** `options`:

| Option          | Required | Meaning                                                                                                                                                                  |
| --------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `merchantPk`    | yes      | your public key (33-byte compressed hex); `params.merchantPk` must be it                                                                                                 |
| `payoutScripts` | yes      | the pkScripts (`5120…` hex) of the payout addresses you accept (current and older ones); `params.merchantScript` in it                                                   |
| `arbiterPk`     | yes      | the arbiter key you pinned once (the gateway's `ADMIN_PUBKEY`, `arbiterPubkey` of `GET /api/public/config`); `params.arbiterPk` must be it                               |
| `maxFeeBps`     | yes      | the highest fee percentage you accept, basis points (0..10000); `params.fee ≤ computeFee(amount, maxFeeBps, dust)`                                                       |
| `timing`        | yes      | `{ arbitrationSec, renewalWindowSec, disputeWindowSec? }` as you recorded them from `timing` of `GET /api/public/config`; without `disputeWindowSec` 14 days are allowed |
| `operator`      | no       | the operator's info; default `getOperatorInfo()` (`GET <operator>/v1/info`), fetched from the operator, never the gateway                                                |
| `now`           | no       | the clock for the timestamp check                                                                                                                                        |

A missing, empty or malformed required option throws: the check can never be
skipped by an unset environment variable. Then, in order (any mismatch throws):

1. the HMAC (constant time) and `t` within `toleranceSec`;
2. the event's shape: known `type`, `data.status` matching it, integer sats, `flags`/`txids`
   arrays, a 64-hex `contractVersion`. Only `payment.expired` may carry no contract
   (`params` and `contractAddress` both null). A `price`, when present, is a supported currency and positive
   integer cents, and a `rate` never comes without it. `amount` and `fee` are null only, and always, in a
   priced `payment.expired` without a contract (which has no rate either);
3. **your evidence**: `params.merchantPk` is `options.merchantPk`, `params.merchantScript` is one of
   `options.payoutScripts` (case-insensitive);
4. `data.amount` / `data.fee` equal `params.amount` / `params.fee`;
5. **your pins**: `params.arbiterPk` is `options.arbiterPk`; `validatePaymentParams` (the contract's
   own rules, with the operator's dust) passes; `params.fee` is at most
   `computeFee(amount, maxFeeBps, dust)`; `params.maxRenewFee` is `computeMaxRenewFee(amount)`
   (0.2 %, rounded up); `params.renewalWindow` is `timing.renewalWindowSec` and
   `params.arbitrateBy - params.claimAt` is `timing.arbitrationSec`, both inside the bounds built into
   the app ([contract.md](../contract.md#timing-bounds));
6. `paymentRef = sha256(merchantPk[33] ‖ utf8(paymentId) ‖ u16be(len(reference)) ‖ utf8(reference) ‖ nonce[32])`
   (`computePaymentRef`) from the event's own fields equals `params.paymentRef`: the contract is
   bound to this payment, so the gateway cannot claim the money paid for order X settled order Y;
7. `data.contractVersion` is a contract version this code knows (`findContractVersion`: the current one
   or an archived one), and `deriveContract(params, operator, version)` (the Arkade SDK, offline, with
   that version's artifacts) gives `data.contractAddress`;
8. `params.claimAt` is at most one dispute window (plus 10 minutes) from now: the registration it counts
   from is in the past, so a later one would keep your money open to a dispute for longer than published.
   An earlier or past `claimAt` is fine: a late event has one, and it pays you sooner;
9. of a priced payment (`checkRate`, `src/lib/rate/check.ts`): `rate` holds the quotes its currency needs, signed
   by a DIA key pinned in the code, recent at `fixedAt`, and `claimAt − fixedAt` is 1 to 14 days (else
   "rate does not verify"); the price converts at it to exactly `amount` (else "amount is not the price at the
   event's rate"). No extra option is needed. Unlike the pay page, this check has no clock of the sale: it
   proves the rate was DIA's shortly before `fixedAt`, not when the sale was made.

It returns the parsed event. What remains for you: compare `reference` with your order, then what you asked
for, and check the coin. An order priced in a currency compares `data.price` (currency and cents) with its own: a
good rate says nothing about the price asked, and an event without `price` is not that order's. An order in sats
compares `data.amount` and expects no `price`. In TypeScript `amount` and `fee` are `number | null`; a payment in
sats always has numbers.

### Check the coin

`verifyPaymentCoin(event, { indexerUrl, minLifetimeMs?, now? })` (`src/lib/webhooks/verify-coin.ts`)
reads the coins at the event's contract address from the Arkade operator's indexer. Pass the event
`verifyPaymentEvent` **returned** (that is what re-derived the address) and the operator's URL from
your own configuration. It answers `{ ok: true, coin: { outpoint, value } }` when one unspent coin
carries the contract's whole `amount` (coins are not added up, as in the contract) and is not swept,
unrolled, carrying an Arkade asset or within `minLifetimeMs` (default 12 hours, the gateway's own rule for `payment.paid`) of its batch expiry.
Otherwise `{ ok: false, reason }`:

| `reason`      | Meaning                                                                  | Do                                                                              |
| ------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `no-coin`     | nothing was ever sent to the contract                                    | do not ship; an event that says `paid` here is suspicious                       |
| `underfunded` | only coins below the amount                                              | do not ship                                                                     |
| `unsafe`      | the coin may not last (swept, unrolled, near its expiry) or has an asset | hold and check again (the gateway renews a coin near its expiry within minutes) |
| `spent`       | the coin was there and moved on (released, refunded, disputed) since     | read the payment's current status first                                         |

It throws when the indexer cannot be read: answer 5xx and let the gateway retry. The check is meant for
`payment.paid`; after a payment settles its coin is `spent` by definition.

### Files to copy

There is no package. Copy these files with their relative layout and replace the `@/` imports (a test,
`copy-list.test.ts`, keeps the list complete). Copy `contracts/*.generated.ts` again after a contract
upgrade: events name their contract version and an unknown one is refused. Copy `src/lib/rate/quote.ts` again when
the price oracle's signer keys change ([rates](../checkout/rates.md#signer-keys)): they are pinned in it, and priced
events signed with a new key are refused.

```text title="Files to copy"
contracts/archive.generated.ts
contracts/artifacts.generated.ts
src/lib/ark/operator-url.ts
src/lib/ark/operator.ts
src/lib/contract/artifacts.ts
src/lib/contract/derive.ts
src/lib/contract/fee.ts
src/lib/contract/params.ts
src/lib/contract/payment-ref.ts
src/lib/contract/timing.ts
src/lib/contract/versions.ts
src/lib/memoize.ts
src/lib/rate/check.ts
src/lib/rate/money.ts
src/lib/rate/quote.ts
src/lib/rate/rate.ts
src/lib/webhooks/sign.ts
src/lib/webhooks/verify-coin.ts
```

Dependencies: `node:crypto`, `@scure/base`, `@noble/hashes` (`computePaymentRef`,
`contractVersionOf`, the rate's digest), `@noble/curves` 2.x (the rate's signatures), `zod` 4.x (the
rate's shape) and `@arkade-os/sdk` with the compiled contract (`deriveContract`,
`contracts/artifacts.generated.ts`, `contracts/archive.generated.ts`). It derives with the contract version
each event names, found in its registry (`src/lib/contract/versions.ts`); a standalone copy must keep
every released artifact set and pick it by `contractVersion`.

```ts
import { ArkAddress } from "@arkade-os/sdk";
import { hex } from "@scure/base";
import { verifyPaymentEvent } from "./sign";
import { verifyPaymentCoin } from "./verify-coin";

// Your own evidence, from your configuration — never from the gateway.
const MERCHANT_PUBKEY = requiredEnv("MERCHANT_PUBKEY"); // throws when unset
const PAYOUT_SCRIPTS = requiredEnv("PAYOUT_ADDRESSES") // comma-separated Arkade addresses
  .split(",")
  .map((address) => hex.encode(ArkAddress.decode(address.trim()).pkScript));
// Pinned once (e.g. from GET /api/public/config when you signed up), then never re-read per event.
const PINS = {
  arbiterPk: requiredEnv("ARBITER_PUBKEY"),
  maxFeeBps: Number(requiredEnv("MAX_FEE_BPS")), // e.g. 100 = 1 %
  timing: {
    arbitrationSec: Number(requiredEnv("ARBITRATION_SEC")),
    renewalWindowSec: Number(requiredEnv("RENEWAL_WINDOW_SEC")),
  },
};

export async function POST(request: Request) {
  const body = await request.text(); // the raw body: never re-serialize before verifying
  let event;
  try {
    event = await verifyPaymentEvent(
      body,
      request.headers.get("x-gateway-signature") ?? "",
      requiredEnv("WEBHOOK_SECRET"),
      300,
      { merchantPk: MERCHANT_PUBKEY, payoutScripts: PAYOUT_SCRIPTS, ...PINS }
    );
  } catch {
    return new Response(null, { status: 400 });
  }
  if (await alreadyProcessed(event.id)) return new Response(null, { status: 200 });
  if (event.type === "payment.paid") {
    const order = await findOrder(event.data.reference);
    // Not this shop's (a point of sale or dashboard payment of the same account): nothing to do, and
    // nothing a retry would change, so a 2xx.
    if (!order) return new Response(null, { status: 200 });
    // What you asked for: cents and currency for a priced order, else sats and no price.
    const { price, amount } = event.data;
    const asked = order.price
      ? price?.currency === order.price.currency && price.value === order.price.value
      : !price && amount === order.amountSats;
    if (!asked) {
      await holdForReview(order, "amount");
      return new Response(null, { status: 200 });
    }
    // The indexer, not the gateway: the coin must exist. Throws when it cannot be read (5xx: retry).
    const paid = await verifyPaymentCoin(event, { indexerUrl: requiredEnv("ARKADE_OPERATOR_URL") });
    if (!paid.ok) await holdForReview(order, paid.reason);
    else if (event.data.flags.includes("late")) await holdForReview(order, "late");
    else await markOrderPaid(order, event.data);
  }
  return new Response(null, { status: 200 });
}
```

## Resource → endpoint → backend

| Resource           | Endpoint / caller                                                | Backend                                                                                 |
| ------------------ | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Write an event     | `transition()` (tick and `/api/pay/[id]/sync`), same transaction | `createPaymentEvent` (`src/lib/webhooks/events.ts`)                                     |
| Deliver due events | `GET /api/internal/tick` → `runTick` steps 2–3                   | `deliverDue(now)` (`src/lib/webhooks/deliver.ts`)                                       |
| List deliveries    | `GET /api/merchant/webhook-deliveries?page=N` (session)          | `listWebhookDeliveries` (`src/lib/backend/query-webhooks.ts`)                           |
| Send one request   | `deliverDue`                                                     | `sendWebhook` (`src/lib/webhooks/send.ts`)                                              |
| Reveal the secret  | `POST /api/merchant/webhook-secret/reveal` (signed)              | `getWebhookSecret` (`query-merchant.ts`)                                                |
| Sign / verify      | merchant code                                                    | `signWebhook`, `verifyPaymentEvent` (`sign.ts`), `verifyPaymentCoin` (`verify-coin.ts`) |

UI: `WebhookDeliveriesTable` (`src/components/webhook-deliveries-table.tsx`, `?page` via nuqs) on
`/webhooks`, hook `useWebhookDeliveries` (`src/hooks/merchant.ts`). The list returns 20 events per
page (`{ data, total, pageSize }`), never the payload nor the secret.

## Entities and mechanics

`WebhookEvent` (`webhook_event`): `id` (`evt_…`), `paymentId` (FK, cascade), `type`, `sequence`
(unique per payment, taken under the lock of the payment row), `payload` (the
exact body sent on every attempt, encrypted; null while the event is held, then `facts` is set), `status` (`pending` | `delivered` | `failed` | `no_endpoint`),
`attempts`, `nextAttemptAt` (null when nothing is left to do), `createdAt` (the status change).
`WebhookDelivery` (`webhook_delivery`): one row per attempt, unique on `(eventId, attempt)` —
`eventId`, `attempt` (1..6), `status`
(`delivered` | `retrying` | `failed`), `httpStatus?`, `error?` (one of the codes of
`src/lib/webhooks/errors.ts`, never a body nor node's message, which names addresses and ports),
`nextAttemptAt?`, `createdAt`.

- **Outbox.** `transition()` writes the event in the same database transaction as its winning
  compare-and-set ([../lifecycle.md](../lifecycle.md#statuses-and-transitions)): a crash cannot keep
  the status change without its event, and the loser of a race writes none. The payload is the
  payment as of the change (read inside the transaction).
- **Claim.** `deliverDue` reads the due `pending` events (`nextAttemptAt ≤ now`) and claims each
  (`claimAttempt`) with one compare-and-set on the `nextAttemptAt` and `attempts` it read: it moves
  `nextAttemptAt` to `now + 2 min` and counts the attempt (`attempts + 1`). Claims are serialized
  by it, so two overlapping runs never send the same attempt and every attempt has its own number
  (the unique `(eventId, attempt)` cannot conflict; should it, the event's state still moves on).
  The result (delivery row + event update, the latter only while the claim still holds) is written
  in one transaction.
- **Budget.** One tick calls `deliverDue` with a deadline: no attempt starts later than 40 s into the run
  ([../lifecycle.md](../lifecycle.md#the-tick)). An attempt ends within 10 s whatever the endpoint does
  (the sender races everything against its timeout, and `deliverOne` has a second deadline at 11 s), so
  a run always ends in time.
- **Crash.** A run that dies mid-attempt leaves the event due again once the 2-minute claim lapses,
  as the next attempt: the interrupted one counts (it may have been sent) and has no delivery row,
  and the merchant may get the same event id twice. If the interrupted attempt was the 6th, the
  event becomes `failed` without another send.
- **Logs** name the event id, the attempt and the HTTP status or error only — never the URL, the
  body or the secret.
