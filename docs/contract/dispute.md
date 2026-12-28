# The dispute path (cross-cutting, L3)

A buyer who is unhappy before `claimAt` (T) moves the coin from `PaymentOpen` to `PaymentDisputed`.
From there exactly one of four things settles it. The gateway signs nothing: every spend is built
and signed in the browser of the party that owns the leaf, from **verified** parameters and a coin
read from the operator's indexer ([contract.md](../contract.md#spend-builders)).

## Who signs what, and when

| Step | Who                    | What                                                                                                                                                                        | Where                                                                                                                        |
| ---- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1    | buyer (receipt key)    | `dispute` before T: the whole coin to the disputed contract (`submitDispute`), then the reason `POST /api/pay/<id>/dispute` signed by the buyer                             | `ReceiptDisputeDialog`, `useOpenDispute` ([checkout.md](../checkout.md#after-payment))                                       |
| 2    | watcher                | sees the `dispute` transaction: `paid` (or unpaid, with an underpaid coin) → `disputed`, `payment.disputed` webhook, `coinOutpoint` follows output 0                        | [lifecycle.md](../lifecycle.md)                                                                                              |
| 3    | all three parties      | end-to-end encrypted chat, open as soon as the reason is stored (10 messages per party until step 2) and while `disputed`                                                   | [crypto/chat.md](../crypto/chat.md)                                                                                          |
| 4a   | arbiter before T2      | `arbitrate`: `[merchant m, buyer V − F − m, fee F]` (`submitArbitrate`), then `POST /api/admin/disputes/<id>/verdict` records `{ buyerAmount, txid }`                       | `AdminVerdictForm`, `useSubmitVerdict` ([admin.md](../admin.md))                                                             |
| 4b   | the merchant, any time | `refund` of the disputed coin: the whole coin to the buyer (a concession)                                                                                                   | merchant payment detail ([merchant.md](../merchant.md))                                                                      |
| 4d   | merchant and buyer     | `partialRefund` of the disputed coin: `[merchant m, buyer V − F − m, fee F]`, the merchant picks m and signs first, the buyer co-signs and submits; no arbiter, no deadline | merchant payment detail, receipt ([merchant.md](../merchant.md#partial-refund), [checkout.md](../checkout.md#after-payment)) |
| 4c   | nobody, after T2       | `fallback` (keyless, the tick or the buyer's **Get my refund now**): `[buyer V − F, fee F]`                                                                                 | `submitPendingSpends` ([lifecycle.md](../lifecycle.md#keyless-spends-srclibbackendmutations-spendsts)), `useFallbackCoin`    |

## The four outcomes

| Outcome              | Spend           | Final status                                | Buyer gets                | Merchant gets | Fee |
| -------------------- | --------------- | ------------------------------------------- | ------------------------- | ------------- | --- |
| Arbitrated           | `arbitrate`     | `resolved` (verdict `arbitrate`)            | the arbiter's share       | V − F − buyer | F   |
| Arbiter silent       | `fallback`      | `resolved` (verdict `fallback`)             | V − F                     | 0             | F   |
| Merchant concession  | `refund`        | `refunded`                                  | V                         | 0             | 0   |
| Settled by agreement | `partialRefund` | `refunded` (`refundedAmount` = buyer's leg) | what the merchant offered | V − F − buyer | F   |

`computeVerdictSplit` (`src/lib/verdict.ts`) refuses exactly what `buildSpend("arbitrate")` and
`buildSpend("partialRefund")` refuse (the two share one layout and one set of rules)
(legs at or below dust, merchant above amount − fee, a coin that is only the fee).

## Timing

`T = claimAt = registration + DISPUTE_WINDOW_DAYS`: `dispute` only before it, `claim` after.
`T2 = arbitrateBy = T + ARBITRATION_DAYS`: `arbitrate` only before it, `fallback` after.
The server enforces the same cut-offs on the records (`storeDispute`: `claimAt > now`;
`storeVerdict`: `arbitrateBy > now`); the operator's clock enforces them on the spends. Both
records are evidence only: the status moves when the watcher sees the transaction.

<a id="two-disputed-payments"></a>

**Two disputed payments.** A buyer who paid twice can dispute both coins, or only the extra one. The jobs renew each and
send it back with `fallback` after T2 ([lifecycle.md](../lifecycle.md#disputed-extras)); the merchant can refund each. The
payment's status, verdict and webhooks follow its own coin only. The arbiter's page decides on one coin at a time, the
payment's own first. While another funded one is there the page still offers a verdict on it, which the contract allows until T2,
but the gateway keeps one verdict record per payment (409 for a second). Once the payment is `resolved` it is off the
list and opens only by its address. A payment whose extra coin alone is disputed is not `disputed`: the arbiter
cannot open it.

## What each browser verifies

- **Buyer**: the whole contract (`verifyPaymentContract`) before it signs `dispute`; the coin must be
  at the verified open script; the disputed script is the one it derived itself. **Report a problem**
  is offered from that coin, the verified `claimAt` and the browser's clock, never from the status the
  gateway reports, and also for an underpaid (funded) coin, which the contract lets the buyer dispute.
  If the message did not reach the gateway, the page offers to send it again before `claimAt` while the
  coin is on hold without one, with the txid of the `dispute` transaction itself (`disputeTxidOf`; not
  offered when that cannot be read: a renewed coin carries another txid). The chat shows as soon as this
  browser finds the coin on hold, with or without a reason. With a second payment still in the open
  contract the page warns that it is not under review.
- **Merchant**: `verifyMerchantPayment` against its own key; the chat parties come from the verified
  contract.
- **Arbiter**: `verifyDisputeForArbiter` (params shape, its own key as `arbiterPk`, amount and fee,
  `paymentRef` recomputed from the payment's id, reference and nonce, re-derived address), then a coin
  must sit, or have sat, **funded**, at the derived **disputed** script (`readContractHistory`): that proves the keys and payees
  (merchant, buyer refund, fee) are the real on-chain contract. The page checks this when it opens
  (`useDisputeCheck`), before anything on it is presented as true: the buyer's reason is shown as
  evidence only from the body signed by the contract's `buyerPk` for this payment
  (`verifyDisputeReason`), the chat runs with the contract's keys, and the verdict form computes its
  choices from the value of the coin on the network. Without such a coin the contract is only
  "consistent, not proven" (`disputeAccess`): the gateway could have invented it with its own keys, so
  nothing is called the buyer's and the chat stays closed. Names and the description stay the gateway's words.
- **Chat** (all parties): the keys come from the page (the arbiter must be the browser's TOFU pin),
  never from the chat API; `verifyChatMessages` checks authorship, signatures, recipients and the hash
  chain, and the envelope's key commitment that all parties were given the same text, before anything
  is shown.

## End-to-end check

`pnpm e2e:dispute` (`scripts/e2e-dispute.ts`) runs both settling paths on mutinynet over HTTP and
with the app's own libraries. **Needs funded test keys** (`E2E_KEYS`, default `spike/.keys.json`:
`{ funder, merchant, buyer, arbiter, owner }`), about 6,000 sats plus fees; ports: Postgres 5438,
app 3202, webhook receiver 3203; build dir `.next-e2e-dispute`; `DISPUTE_WINDOW_DAYS` /
`ARBITRATION_DAYS` = 300 s / 150 s. Setup is the happy path's (admin fee settings, merchant account,
payout, webhook, API key).

- **D1 (arbitrated)**: create, register, `verifyPaymentContract`, fund, `paid`; the buyer disputes
  as the receipt does; `disputed` and `payment.disputed` verified; a second reason answers 409; a
  chat message by a non-party answers 403; buyer, merchant and arbiter each send one message and all
  three decrypt all three with a clean chain; the arbiter verifies, splits 70/30 of V − F, submits
  `arbitrate` and posts the verdict record; `resolved`; the transaction's payouts on the indexer
  are `[merchant, buyer, fee]` as built; `payment.resolved` verified with `verifyPaymentEvent`.
- **D2 (fallback)**: same dispute, nobody arbitrates; after T2 the tick submits `fallback`;
  `resolved`, payouts `[buyer V − F, fee F]` on the indexer.
- **D3 (amicable)**: same dispute; the merchant verifies the contract with its own code, reads the
  disputed coin, offers a 700-sat partial refund (signs first, `POST .../refund-offer`), the buyer
  rebuilds it from its own verified view and co-signs; `refunded`, `refundedAmount` 700, payouts
  `[merchant, buyer, fee]` on the indexer, `payment.refunded` with `refundAmount` verified. (`pnpm
e2e:happy` has the same agreement on a paid coin, P7.)

The spend's function (arbitrate vs fallback) is told apart by its output layout (three payouts vs
two); the script does not read the watcher's `verdict` column (the API does not expose it).
