# The exchange rate, end to end

A merchant can price a payment in US dollars or euros. Funds stay sats: the price (integer cents) says how many,
and the sats are fixed when the buyer clicks **Pay**, from prices that DIA signs and every browser verifies.
This file holds the mechanics and limits of that rate. What each screen shows:
[../checkout.md](../checkout.md#priced-payments), [../merchant.md](../merchant.md#priced-payments),
[../admin.md](../admin.md#what-the-dispute-page-checks).

## Source

DIA's registry `0x5612599CF48032d7428399d5Fcb99eDcc75c06A7` on DIA Lasernet (chain 1050), read over JSON-RPC
(`DIA_RPC_URL`, default `https://rpc.diadata.org/`) with `getLatestIntentByType("OracleUpdate", <symbol>)`.
Symbols: `BTC/USD` for dollars; `BTC/USD` and `EUR/USD` for euros (there is no `BTC/EUR`). Prices have 18
decimals.

A **quote** is what DIA signed for one symbol (EIP-712 `OracleIntent`, domain "DIA Oracle", version "1.0"):
symbol, price, timestamp, nonce, expiry, signature. A **rate** is the quotes a currency needs plus `fixedAt`,
the second they were used. The registry is not documented by DIA.

| Code                                                | What                                                               |
| --------------------------------------------------- | ------------------------------------------------------------------ |
| `src/lib/rate/quote.ts`                             | EIP-712 digest, pinned signer keys, `verifyQuote`                  |
| `src/lib/rate/rate.ts`                              | `verifyRate`, conversions (BigInt only)                            |
| `src/lib/rate/check.ts`                             | `checkRate`, `checkBuyerRate`                                      |
| `src/lib/rate/current.ts`, `useCurrentRate`         | today's rate in the browser, for estimates                         |
| `src/lib/rate/money.ts`                             | currencies, price bounds, format and parse of cents                |
| `src/lib/backend/rates.ts`                          | reading DIA and sharing the quotes (`currentQuotes`, `fixRate`)    |
| `GET /api/public/rates`                             | `{ quotes }`, unauthenticated, cached 10 s ([ddos.md](../ddos.md)) |
| `oracle_quote`, `payment.rate`, `payment.late_rate` | storage ([data.md](../data.md#priced-payments))                    |

The server, the browsers and webhook verification share the pure modules, so they agree to the sat:
`sats = ceil(cents × 10^6 × eurUsd / btcUsd)`, with `eurUsd = 10^18` for dollars.

## Signer keys

DIA signs with two keys that alternate on every symbol. They are pinned in the code (`RATE_SIGNERS`,
`quote.ts`); no server ever sends a key.

- `02b79a8537202478fb5285c4b580d32160471c2671ad8cc0711f9dd8c88f962277`
- `03fb74e0b3dc502fa43e71e8b56cbf30a8ea5142356aed445f267a85a615ff0da4`

**Rotation.** A key change needs a release.

1. A new DIA key: add it to `RATE_SIGNERS`. Until it is released, its quotes are refused and, while DIA signs
   with it, no priced payment can start (the server logs `unverified or stale`).
2. A retired or stolen key: keep its entry and set `validUntil` (unix seconds). From that second on it verifies
   nothing; rates fixed before still verify. Deleting the entry would make old receipts fail. `validUntil` is
   compared with `fixedAt`, which is the sender's word: where no clock of the sale checks it (merchant detail,
   arbiter, webhooks), whoever holds a stolen key and controls the gateway can backdate it.
3. Release the web app, then the mobile app. **Merchants who copied the webhook helper must copy
   `src/lib/rate/quote.ts` again**, or their `verifyPaymentEvent` refuses priced events.

## Age limits

| Who                           | Rule                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------- |
| Server, using a quote         | at most 60 s old, at most 30 s ahead, not expired                                |
| Every verifier (`verifyRate`) | each quote at most 120 s older and 30 s newer than `fixedAt`, `fixedAt` < expiry |
| `checkRate`                   | `claimAt − fixedAt` in the app's dispute-window bounds (1 to 14 days)            |
| Buyer (`checkBuyerRate`)      | and `fixedAt` within 600 s of the registration                                   |
| New payment dialog            | and `fixedAt` no earlier than the sale (5 minutes of tolerance)                  |
| Merchant's browser, late rate | and `fixedAt` from 5 minutes before the money arrived to 24 hours after it       |

The last row is the late rate (`late_rate`, what a late payment was worth), checked by `latePaymentWorth`
([../merchant.md](../merchant.md#late-worth)).

Test timing (`NEXT_PUBLIC_ALLOW_TEST_TIMING`, never in a production build) lifts the window bounds; `claimAt`
must still be after `fixedAt`.

## Reading DIA

At most one read per symbol every 10 s across all instances (`oracle_quote.claimed_at`, taken in one
statement). A stored quote at most 10 s old is used as it is. Read and wait end within 3 s, a caller within
about 3.5 s. A quote is verified before it is stored and after it is loaded: the table is not trusted. When a
new read fails, a stored quote at most 60 s old still serves. Details: [ddos.md](../ddos.md#4-budgets-on-each-request).

## From creation to receipt

1. **Creation** (`price: { currency, value }`, 100 to 10,000,000 cents) stores the price and no sats: `amount`
   and `fee` are null. The oracle is not asked. The link's pin (`link-pin:v2`) holds currency and cents
   ([checkout.md](../checkout.md#the-payment-link)).
2. **Before Pay** the page shows the price and, with a recent verified rate, about how many sats it is. The
   estimate decides nothing.
3. **Pay** (`registerBuyer`): after every other refusal, `fixRate` takes the quotes and `fixedAt`; then
   `amount = satsForPrice(…)`, the fee, and `claimAt = fixedAt + dispute window`. One compare-and-set writes
   `amount`, `fee`, `rate`, `quote_mac` and the contract together, so of two buyers the winner's rate is stored.
   `terms_mac` covers currency and price, `quote_mac` covers `amount`, `fee` and `rate`
   ([data.md](../data.md#sealed-payments)). Without a rate: 503, nothing written, the link stays `created` and
   the same key can try again. A price that is too many or too few sats for a contract: 409.
4. **After Pay** everything is sats. Wallets and Lightning use the contract's sats; refunds and disputes use the
   payment's rate to show and type values, never today's.
5. **Late payments**: the next tick stores what one was worth (`late_rate`,
   [lifecycle.md](../lifecycle.md#statuses-and-transitions)), best effort, within an hour of detection.

No step that records money, and no refund, dispute, claim or renewal, needs the oracle.

## What each browser checks

The rate check is apart from the contract check: the rate says nothing about who the contract pays, so a bad
one stops a new payment or a "Paid", never an action on money ([contract.md](../contract.md#rate-check)). The
quotes' signatures, ages and symbols, and that the price converts to exactly the verified contract's `amount`,
are checked everywhere below.

| Who                                   | Price it holds it against                       | Time                                                                                               | A bad rate                                                  |
| ------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Buyer's pay page                      | the link's pin                                  | this browser's registration time; on a device without the record, `claimAt` − the published window | no QR, no Lightning ([lightning.md](lightning.md#bad-rate)) |
| Receipt and PDF                       | the link's pin                                  | the same                                                                                           | sats, with a warning                                        |
| New payment dialog                    | the price the merchant typed                    | `fixedAt` not before the sale                                                                      | never "Paid", it says why                                   |
| Merchant's payment detail             | the gateway's `price`                           | `claimAt − fixedAt` only                                                                           | sats only; no action is paused                              |
| Merchant's late payment line          | the payment's `price`, already checked          | from 5 minutes before the money arrived to 24 hours after; unknown arrival: not shown              | not shown ([../merchant.md](../merchant.md#late-worth))     |
| Arbiter's dispute page                | the gateway's `price`                           | `claimAt − fixedAt` only                                                                           | sats only                                                   |
| `verifyPaymentEvent` (the integrator) | the event's `price`: compare it with your order | `claimAt − fixedAt` only                                                                           | throws ([webhooks.md](../merchant/webhooks.md))             |

## When the oracle is down

- No priced payment can start: **Pay** answers "The exchange rate is not available right now." with **Try
  again**. The estimates are left out.
- Unaffected: sats payments; creating priced links; payments already registered (their quotes are stored);
  refunds, disputes, claims, renewals, webhooks.
- A late priced payment may get no `late_rate`: the `late` flag stands alone.

## Limits and trust

- **The gateway chooses among recent signed rates, and cannot invent one.** For a buyer on the device that
  clicked Pay: any rate of roughly the last 12 minutes (600 s of clock tolerance plus 120 s of quote age).
  On a device with only the receipt code the registration time is the gateway's word, so only the pay stage's
  freshness (a pay window and 10 minutes, the window as published) bounds it: about half an hour with a
  10-minute pay window, more if the gateway publishes a longer one (1 hour at most).
- **The merchant's dialog** accepts any signed rate from 5 minutes before the link was made. A gateway
  colluding with a buyer can pick the best one for the buyer since then.
- **The late rate** is the gateway's choice among rates DIA signed for up to 24 hours after the money arrived.
- **No clock of the sale** in the merchant's detail, the arbiter's page and `verifyPaymentEvent`: they prove the
  rate was DIA's shortly before `fixedAt`, not when the sale was made.
- **DIA is trusted for the price.** Whoever holds its keys can sign any price and it passes. There is no second
  source.
- **The arbiter's price is not tied to the payment** by a link pin: a gateway could show another price with
  another signed rate that gives the same sats. The sats decide, so no money follows from it.
- **A writer of the database alone** (without `AT_REST_KEY`) can clear `buyer_pubkey`, `contract_address` and
  the four quote columns of a registered priced row, which then reads as unregistered. It denies service and
  moves no sats.
- **A price near 1.00** can fall below the contract's minimum (about 660 sats) when BTC is above about $150,000:
  Pay answers 409.
- **A refund returns sats, not the price**: their value may have moved. A full refund returns the whole coin.
- **The late rate comes with the next tick**, up to about 15 minutes after a detection by the public sync or the
  renewal job. It shows its date; the gateway chooses when it is read.

## Environment variables

All in `.env.example`.

| Variable                           |                                                                                                                                                                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_FIAT_PRICING_ENABLED` | `true` is on; default off; inlined at build time. Gates creating priced payments (422) and choosing a currency. Payments already priced keep working, and a stored currency is ignored by the dashboard |
| `DIA_RPC_URL`                      | server only; the public RPC limits requests, so production can use a provider's URL with a key. Never logged                                                                                            |
| `NEXT_PUBLIC_TEST_RATE_SIGNER`     | tests only: the public key of a stand-in oracle. A production build ignores it                                                                                                                          |

## Tests

- Unit (`pnpm test`): `src/lib/rate/*.test.ts`, with recorded real quotes of both keys; `late-worth.test.ts`,
  `webhooks/sign.test.ts`. `src/test/dia-oracle.ts` is the stand-in's signing.
- Database (`pnpm test:db`): `backend/rates.db.test.ts`, `payment-shapes.db.test.ts`, the public rates route,
  checkout, payments, sync and delivery suites.
- Browser: `e2e/currency.spec.ts` against `e2e/oracle.ts` ([testing.md](../testing.md)).

## Turning the flag on

The feature is left out of the public docs and site while the flag is off.

**First:**

- The mobile app handles a null `amount`, shows `price` and knows the v2 pin. One unopened priced payment
  breaks its payment list otherwise.
- Check one live `GET /api/public/rates`: the decoder of the registry's answer has no test on a live one.
- Before mainnet, ask DIA about support, key rotation and an API key.

**Then publish, in the same release:**

- `content/docs/concepts.mdx`: prices in a currency; it says today there is no fiat conversion.
- `content/docs/quickstart.mdx` and `nextjs-guide.mdx`: creating with `price`; `amount` and `fee` are null until
  **Pay**; compare `price` with the order.
- `content/docs/merchant-setup.mdx`: the currency setting, the setup step, New payment in a currency.
- `content/docs/payment-lifecycle.mdx`: when the sats are fixed, an expired link without sats, late priced
  payments.
- `content/docs/partial-refund.mdx`: refunds typed in the currency, `refundedItems` in cents (`value`).
- `content/docs/webhooks.mdx`: the `price` and `rate` fields, the rate check of `verifyPaymentEvent`, and
  copying the helper again when the signer keys change. Its list of files already has `src/lib/rate/`.
- `content/docs/errors.mdx`: the 422s of `price` (out of bounds, lines that do not add up, sent with `amount`).
- API reference: publish `price` in the create request, and `price`, `rate` and `value` in payments and events.
  Today `src/lib/openapi/document.ts` deletes `price` from the request, `schemas.ts` marks fields reserved and
  `document.test.ts` asserts it; change them and run `pnpm docs:openapi`.
- The public site: the FAQ says there is no conversion (`src/components/landing/faq.tsx`).
