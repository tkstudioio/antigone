# The payment contract (cross-cutting)

Every payment is one Arkade covenant: a coin at a `PaymentOpen` address that the script, not the
gateway, decides how to spend (`release`, `claim`, `refund`, `dispute`, `bounce`, `renew`, `exit`),
and a `PaymentDisputed` address a `dispute` moves it to (`arbitrate`, `refund`, `fallback`, `renew`,
`exit`). The sources, functions, output layouts and transaction pictures are in
[`contracts/README.md`](../contracts/README.md); what the mutinynet spike measured (dust, exit delay,
batch lifetime, fees, renewal) is in [contract/spike-findings.md](contract/spike-findings.md).

## Code

| Piece                  | Path                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Sources and artifacts  | `contracts/payment.ark`, `contracts/payment_disputed.ark`, `*.artifact.json`, `artifacts.generated.ts`              |
| Parameters, validation | `src/lib/contract/params.ts` (`PaymentParams`, `validatePaymentParams`, `buildPaymentParams`, `BATCH_LIFETIME_SEC`) |
| Fee arithmetic         | `src/lib/contract/fee.ts` (`computeFee`, `computeMaxRenewFee`, `RENEWALS`, `isPayableAmount`)                       |
| Payment reference      | `src/lib/contract/payment-ref.ts` (`computePaymentRef`, `newPaymentId`)                                             |
| Address derivation     | `src/lib/contract/derive.ts` (`deriveContract`, async; exactly what the SDK client derives; also every leaf)        |
| Spend classification   | `src/lib/contract/classify.ts` (`classifySpend`, `renewedCoin`; see [lifecycle.md](lifecycle.md))                   |
| Browser verification   | `src/lib/contract/verify.ts` (`verifyPaymentContract`, `MISMATCH_LABELS`)                                           |
| Operator info          | `src/lib/ark/operator.ts` (`getOperatorInfo`, browser and server)                                                   |
| Address helpers        | `src/lib/ark/address.ts` (`isArkadeAddress`, `isOnOperator`, `addressToScript`)                                     |

None of these import `server-only`: the server builds a contract with them and the buyer's browser
checks it with the same code.

## Parameters

Constructor order (Ruling R-P2-2), all baked into the script, so the address is unique to them:

| Parameter           | Meaning                                                          | Built by the server from                         |
| ------------------- | ---------------------------------------------------------------- | ------------------------------------------------ |
| `amount`            | sats the buyer pays                                              | the payment (`POST /api/v1/payments`)            |
| `fee`               | `max(dust, ceil(amount × feeBps / 10000))`                       | `feeBps` frozen at creation, operator dust       |
| `merchantPk`        | merchant key (33-byte hex)                                       | the payment's merchant                           |
| `buyerPk`           | buyer key                                                        | the buyer's registration                         |
| `arbiterPk`         | the arbiter (gateway owner) key                                  | `ADMIN_PUBKEY`                                   |
| `merchantScript`    | merchant payout script                                           | the merchant's signed payout action              |
| `buyerRefundScript` | buyer refund script                                              | the buyer's registration                         |
| `feeScript`         | gateway fee script                                               | the arbiter-signed fee action frozen at creation |
| `claimAt`           | unix s: `dispute` before, `claim` after                          | registration time + `DISPUTE_WINDOW_DAYS`        |
| `arbitrateBy`       | unix s: the arbiter's deadline                                   | `claimAt` + `ARBITRATION_DAYS`                   |
| `renewalWindow`     | seconds before batch expiry from which `renew` is allowed        | `RENEW_WINDOW_HOURS`                             |
| `maxRenewFee`       | sats one renewal may take: `ceil(amount × 0.2 %)`                | `computeMaxRenewFee(amount)`                     |
| `paymentRef`        | `sha256(merchantPk ‖ paymentId ‖ u16be len ‖ reference ‖ nonce)` | the payment's id, reference and 32-byte nonce    |

`validatePaymentParams(params, { dust, batchLifetimeSec })` enforces what the script does not bound
(formats, `fee ≥ dust`, `amount − 4·maxRenewFee − fee ≥ dust`, `0 < renewalWindow <
batchLifetimeSec`, `claimAt < arbitrateBy`, `maxRenewFee ≤ computeMaxRenewFee(amount)`). The batch
lifetime is the constant `BATCH_LIFETIME_SEC` (7 days, measured on mutinynet; the operator does not
report it). The server runs it in `buildPaymentParams`; the browser runs it again.

## How the buyer's browser verifies a contract

`verifyPaymentContract(input)` (async, never throws) returns `{ ok: true, params, address, derived,
displayName, feeBps }` or `{ ok: false, mismatches }`. Each check compares the server's value with a
source the server cannot forge. Any mismatch blocks the QR ([checkout.md](checkout.md)).

| Mismatch            | Check                                                                                                                                                                                      | Independent source                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| `params`            | shape (`paymentParamsSchema`); nothing else is checked when it fails                                                                                                                       | —                                                               |
| (rule names)        | `validatePaymentParams` with the operator's dust and `BATCH_LIFETIME_SEC`                                                                                                                  | the operator's own `GET /v1/info`, read by the browser          |
| `amount`            | `params.amount` = the amount the checkout shows                                                                                                                                            | what the buyer agreed to pay                                    |
| `buyerPk`           | = the key this browser generated                                                                                                                                                           | `pay:<id>` in `localStorage`                                    |
| `buyerRefundScript` | = script of the refund address the buyer entered                                                                                                                                           | `pay:<id>`                                                      |
| `merchantPk`        | = the merchant this checkout shows (name, identicon)                                                                                                                                       | the page's merchant identity                                    |
| `merchantScript`    | payout action signed by `params.merchantPk` (`PUT /api/merchant/settings`), body exactly `{ displayName, payoutAddress }`, address on the operator's key, script = `params.merchantScript` | the merchant's Schnorr signature; the operator's `signerPubkey` |
| `arbiterPk`         | = the arbiter key **pinned in this browser** (`trustedArbiter`)                                                                                                                            | TOFU pin (`src/lib/arbiter-pin.ts`), set before the key is used |
| `feeScript`         | fee action signed by the **pinned** key (`PUT /api/admin/settings`), address on the operator's key, script = `params.feeScript`                                                            | the arbiter's signature; the pin; the operator's key            |
| `fee`               | = `computeFee(amount, feeBps, dust)`, `feeBps` from the signed fee body, dust from the operator                                                                                            | arbiter signature; operator info                                |
| `maxRenewFee`       | = `computeMaxRenewFee(amount)`                                                                                                                                                             | arithmetic                                                      |
| `renewalWindow`     | = `timing.renewalWindowSec` of `GET /api/public/config`                                                                                                                                    | the gateway's published policy                                  |
| `claimAt`           | within `CLAIM_AT_TOLERANCE_SEC` (600 s) of `registeredAt + timing.disputeWindowSec`                                                                                                        | this browser's clock at registration (stored in `pay:<id>`)     |
| `arbitrateBy`       | = `claimAt + timing.arbitrationSec`                                                                                                                                                        | the published policy                                            |
| `paymentRef`        | recomputed from `(merchantPk, paymentId, reference, nonce)`                                                                                                                                | hashing                                                         |
| `operator`          | the server's address decodes on the operator's network with the operator's `signerPubkey`                                                                                                  | the operator's own info                                         |
| `address`           | `deriveContract(params, operator)` (bundled artifacts, browser's operator info) = the server's address                                                                                     | re-derivation in the browser                                    |

Notes:

- The arbiter is pinned **before** `/api/public/config`'s key is used to verify the fee action, and
  the fee action is verified against the pin, never against the key the server reports. A server
  that swaps the arbiter key and re-signs a fee address with its own key fails `arbiterPk` and
  `feeScript`.
- The derivation uses the artifacts bundled into the app (`artifacts.generated.ts`), not anything
  the server sends: the server cannot hand the browser another contract version.
- The timing values are the gateway's own policy, so the browser can only check that the contract
  matches what is published and what the page shows (the dispute window in the summary, the
  `claimAt` date in the pay step), and that `claimAt` is anchored on its own registration time.
- **Trust limit (merchant identity):** the merchant's identity (`merchantPk`) reaches the buyer through the gateway.
  The browser checks that the payout address is signed by that key and that the page shows that
  key, but it cannot know by itself that the key is the shop's: a gateway serving a fake merchant
  with its own signed payout would pass. The merchant detects it (its dashboard and webhooks verify
  every contract against its own key); pinning the merchant key from the merchant's own site is a
  possible later step.
- **The amount is server-sourced too.** `expected.amount` is the amount the view reports
  (`view.amount`): the browser checks that the contract asks for exactly what the page shows the
  buyer, not that it is the merchant's price. A server could show and contract a different amount;
  the buyer sees it before paying, and the merchant detects it (its own payment record and
  webhooks), but the buyer's browser cannot.
- **Rollback limit** (same as the merchant dashboard, [merchant.md](merchant.md)): a server can
  publish an **older** payout or fee action that was validly signed at the time. The funds still go
  to an address the merchant (or the arbiter) signed, but not necessarily the current one. (The fee
  action is deliberately the one frozen at the payment's creation, spec 6.)
