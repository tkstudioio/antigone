# Webhooks — payment events, signature, retries, verification

When one of your payments changes status, the gateway `POST`s a signed JSON event to the webhook URL
you set on the **Webhooks** page (spec 7.4). Do not trust the event because it is signed: the
signature only proves the gateway sent it. Verify the contract it describes as well
([below](#verify-an-event-verifypaymentevent)), then read the coin from the Arkade indexer before
you ship.

## Events

| Type               | Sent when the payment becomes                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| `payment.paid`     | `paid`: a coin carrying the whole `amount` arrived at the contract address (on time or late)        |
| `payment.disputed` | `disputed`: the buyer opened a dispute (`dispute`)                                                  |
| `payment.released` | `released`: paid out to you by `release` (buyer and merchant) or `claim` (after the dispute window) |
| `payment.refunded` | `refunded`: back to the buyer by your `refund`, or by `bounce` (flag `bounced`)                     |
| `payment.resolved` | `resolved`: the arbiter's verdict (`arbitrate`) or the deadline split (`fallback`)                  |
| `payment.expired`  | `expired`: the checkout expired unpaid (a payment that arrives later still sends `payment.paid`)    |

The status machine is in [../lifecycle.md](../lifecycle.md). An underpaid payment that is refunded
or claimed sends `payment.refunded` / `payment.released` without a `payment.paid` before it.

## Payload

```json
{
  "id": "evt_5f0c…(32 hex)",
  "type": "payment.paid",
  "createdAt": "2026-12-09T12:00:00.000Z",
  "data": {
    "paymentId": "pay_…",
    "reference": "order-42",
    "nonce": "…64 hex…",
    "status": "paid",
    "amount": 100000,
    "fee": 1000,
    "paidAmount": 100000,
    "flags": [],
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

- `id` is the same on every retry of the event: deduplicate on it (delivery is at least once).
- `data.status` is the status after the change; `amount`, `fee`, `paidAmount` are integer sats
  (`paidAmount`: the value of the payment's coin, null before one was seen); `flags` as in the
  payments API ([../lifecycle.md](../lifecycle.md#flags)); `txids`: the funding coin's txid, then each
  Arkade transaction that spent the payment's coin.
- `params` are the contract's frozen constructor parameters and `contractAddress` its Arkade address.
  Both are `null` only in a `payment.expired` of a checkout the buyer never opened (no contract).
- Events are not ordered across retries: compare `data.status` with what you stored.

## Signature

Header `x-gateway-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. The
secret is the `whsec_…` value shown on the Webhooks page (encrypted at rest on the gateway; rotate it
there). `t` is the time of the attempt, so every retry has a fresh signature over the same body.
Compute the HMAC over the **raw** request body (before any JSON parsing), compare it in constant time,
and refuse a `t` more than 5 minutes from your clock.

Signing (`signWebhook(secret, body, t)` in `src/lib/webhooks/sign.ts`) and checking
(`verifyWebhookSignature(body, header, secret, toleranceSec = 300)`) live in the same file.

## Delivery and retries

- `POST` with `content-type: application/json`, a 10 s timeout, **no redirects followed** (a 3xx is a
  failed attempt). Any 2xx is success; the response body is never read nor stored.
- A failed attempt (non-2xx, 3xx, timeout, network error) is retried after **1 m, 5 m, 30 m, 2 h,
  12 h**; after the 6th failed attempt the event is `failed` and not sent again.
- The URL must be `https:`. `http:` is accepted for `localhost` / `127.0.0.1` in development only:
  in production such a URL fails every attempt.
- Events are sent by the gateway's periodic tick (every 5 minutes), so an event may arrive up to a
  few minutes after the change.
- Without a webhook URL the events are still recorded (shown as **No endpoint**) and never sent,
  not even after you set a URL later. If you remove the URL, pending events become **No endpoint**.

The **Deliveries** table on the Webhooks page lists every event of your payments, newest first:
type, payment, status (Pending, Delivered, Failed, No endpoint), attempts, the last response (HTTP
status or error) and the next attempt.

## Verify an event: `verifyPaymentEvent`

`verifyPaymentEvent(body, header, secret, toleranceSec = 300, options?)` (`src/lib/webhooks/sign.ts`)
checks the signature and timestamp, then **recomputes the contract from the event itself**:

1. `paymentRef = sha256(merchantPk[33] ‖ utf8(paymentId) ‖ u16be(len(reference)) ‖ utf8(reference) ‖ nonce[32])`
   (`computePaymentRef`) from `params.merchantPk`, `data.paymentId`, `data.reference`, `data.nonce`
   must equal `params.paymentRef`: the contract is bound to this payment, so the gateway cannot
   claim the money paid for order X settled order Y;
2. `deriveContract(params, operator)` (the Arkade SDK, offline) must give `data.contractAddress`;
3. `data.amount` / `data.fee` must equal `params.amount` / `params.fee`; with `options.merchantPk`,
   `params.merchantPk` must be your key.

It throws on any mismatch and returns the parsed event. The operator info (`signerPubkey`,
`exitDelay`, `network`) is `options.operator` when you pass it; otherwise it is fetched from the
operator itself with `getOperatorInfo()` (`GET <operator>/v1/info`), never from the gateway. Only
`payment.expired` may carry no contract.

What it does not do, and you should: check that `params.merchantScript` is your payout address and
that `reference` / `amount` match your order, then read the coin at `contractAddress` on the Arkade
indexer before shipping.

Dependencies: `node:crypto`, `@scure/base`, `@noble/hashes` (`computePaymentRef`) and
`@arkade-os/sdk` with the compiled contract (`deriveContract`, `contracts/artifacts.generated.ts`).
It derives with the current contract version: a payment created on an older version (its row pins
its own artifacts) would not verify after a contract upgrade.

```ts
import { verifyPaymentEvent } from "./sign";

export async function POST(request: Request) {
  const body = await request.text(); // the raw body: never re-serialize before verifying
  try {
    const event = await verifyPaymentEvent(
      body,
      request.headers.get("x-gateway-signature") ?? "",
      process.env.WEBHOOK_SECRET!,
      300,
      { merchantPk: process.env.MERCHANT_PUBKEY }
    );
    if (await alreadyProcessed(event.id)) return new Response(null, { status: 200 });
    if (event.type === "payment.paid") await markOrderPaid(event.data.reference, event.data);
    return new Response(null, { status: 200 });
  } catch {
    return new Response(null, { status: 400 });
  }
}
```

## Resource → endpoint → backend

| Resource           | Endpoint / caller                                                | Backend                                                       |
| ------------------ | ---------------------------------------------------------------- | ------------------------------------------------------------- |
| Write an event     | `transition()` (tick and `/api/pay/[id]/sync`), same transaction | `createPaymentEvent` (`src/lib/webhooks/events.ts`)           |
| Deliver due events | `GET /api/internal/tick` → `runTick` step 3                      | `deliverDue(now)` (`src/lib/webhooks/deliver.ts`)             |
| List deliveries    | `GET /api/merchant/webhook-deliveries?page=N` (session)          | `listWebhookDeliveries` (`src/lib/backend/query-webhooks.ts`) |
| Sign / verify      | merchant code                                                    | `signWebhook`, `verifyPaymentEvent` (`sign.ts`)               |

UI: `WebhookDeliveriesTable` (`src/components/webhook-deliveries-table.tsx`, `?page` via nuqs) on
`/webhooks`, hook `useWebhookDeliveries` (`src/hooks/merchant.ts`). The list returns 20 events per
page (`{ data, total, pageSize }`), never the payload nor the secret.

## Entities and mechanics

`WebhookEvent` (`webhook_event`): `id` (`evt_…`), `paymentId` (FK, cascade), `type`, `payload` (the
exact body sent on every attempt), `status` (`pending` | `delivered` | `failed` | `no_endpoint`),
`attempts`, `nextAttemptAt` (null when nothing is left to do), `createdAt` (the status change).
`WebhookDelivery` (`webhook_delivery`): one row per attempt — `eventId`, `attempt` (1..6), `status`
(`delivered` | `retrying` | `failed`), `httpStatus?`, `error?` (≤ 200 chars, never a body),
`nextAttemptAt?`, `createdAt`.

- **Outbox.** `transition()` writes the event in the same database transaction as its winning
  compare-and-set ([../lifecycle.md](../lifecycle.md#statuses-and-transitions)): a crash cannot keep
  the status change without its event, and the loser of a race writes none. The payload is the
  payment as of the change (read inside the transaction).
- **Claim.** `deliverDue` reads up to 25 due `pending` events (`nextAttemptAt ≤ now`) and claims each
  by moving its `nextAttemptAt` to `now + 2 min` with a compare-and-set on the value it read, so two
  overlapping runs never send the same attempt. The result (delivery row + event update, the latter
  only while the claim still holds) is written in one transaction. A run that dies mid-attempt
  leaves the event due again after the 2-minute claim: the merchant may then get the same event id
  twice.
- **Logs** name the event id, the attempt and the HTTP status or error only — never the URL, the
  body or the secret.
