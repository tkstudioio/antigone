# Security analysis: `release` signed by buyer + operator only

Verdict: UNCHANGED

Scope: change `PaymentOpen.release` from `merchant + buyer + operator` to `buyer + operator`
(`contracts/payment.ark`). Nothing else in either contract changes. The analysis covers the
covenant, not the UI (the UI side is in [../checkout.md](../checkout.md) and
[../merchant.md](../merchant.md)).

## Why the merchant's signature protected nothing

`release()` runs `settle()`, the same function `claim()` runs after `claimAt`. `settle()` pins
the transaction completely:

- one input; the coin must be `funded` (short of `amount` by at most `4 x maxRenewFee`);
- surplus `value - amount` above dust (330): five outputs `[merchant >= amount - fee, fee >= fee, buyer >= surplus]`
  plus extension and anchor; otherwise four outputs `[merchant >= value - fee, fee >= fee]`;
- the minimums add up to exactly the coin's value and an Arkade transaction has no miner fee, so
  no output can exceed its minimum: nothing is left to redirect.

So whoever may sign cannot choose the outputs. The merchant's key on `release` only gave the
merchant a **veto over timing** (it could withhold its co-signature), and it forced a relay
(buyer presigns, gateway stores, merchant co-signs). The outputs of a buyer-only `release` are
identical, byte for byte, to what `claim` already lets anyone submit after `claimAt`.

## Who can trigger the spend, and when

|           | Before                                                  | After                                           |
| --------- | ------------------------------------------------------- | ----------------------------------------------- |
| `release` | buyer and merchant both, any time before the coin moves | the buyer alone, any time before the coin moves |
| `claim`   | anyone, after `claimAt`                                 | unchanged                                       |

The only new capability: the buyer can make the (fixed) settlement happen before `claimAt`
without the merchant's participation. Who is affected by an early settlement?

- **Buyer**: gives up its own dispute window. It is the buyer's own choice, exactly as signing
  today's presigned release was.
- **Merchant**: is paid earlier, the same sats. No downside.
- **Arbiter / gateway owner**: the fee output is pinned (`>= fee`); no dispute exists, so no
  arbitration is lost that the buyer did not choose to forgo. Unchanged.
- **Operator**: still runs the script and co-signs; the leaf commits to `tweak(operator, release)`.
  Unchanged.

## Can outputs be manipulated?

No. The signature set only affects who must agree, not what the script checks. Considered:

- **Surplus / overpayment**: the surplus output goes to `buyerRefundScript` (pinned in the
  contract), the buyer cannot redirect it, and it cannot shrink the merchant's output because the
  merchant minimum is checked independently.
- **Funded band (underpaid coin)**: the merchant output is `value - fee`, as for `claim`.
  See the caveat below.
- **Dust folding**: a surplus at or below dust folds into the merchant output (`>= value - fee`),
  unchanged.
- **Extra inputs / outputs**: `numInputs == 1` and `numOutputs` are pinned.
- **Replay**: the transaction spends one specific coin; once spent it cannot be replayed. A
  signature over a coin that was later renewed is useless (a renewal creates a new coin). Before,
  a stored presigned release went stale on renewal; now the buyer signs and submits in one step, so
  there is nothing stored to go stale.

## Interaction with the other paths

- **`dispute` (buyer, before `claimAt`)**: mutually exclusive with `release` on the same coin;
  the buyer picks one. Unchanged: today the buyer can also choose never to sign a release.
- **`refund` (merchant)**: still merchant + operator. A merchant that wants to refund races a
  buyer that releases: whichever the operator sees first wins. Today the merchant could simply not
  co-sign; now it must refund before the buyer releases. A merchant that does not want the money can
  still send it back out of band; no funds are lost either way. See "the merchant's veto" below.
- **`partialRefund` (merchant + buyer)**: unchanged. A buyer that releases instead of accepting a
  merchant's open offer simply makes the offer stale (the coin moves); the merchant receives the
  full amount, which is what it had before offering.
- **`renew`, `bounce`, `claim`, `fallback`**: keyless, unchanged. A coin that was renewed between
  the buyer's review and signing is re-read by outpoint before building, as today.
- **`exit` (merchant + buyer, after the exit delay)**: unchanged and still the only path whose
  outputs the two parties choose freely; it needs both signatures as before.

## A stolen or leaked buyer receipt key

The buyer's key derives from the receipt code (`receiptKeyFromCode`), so whoever holds the code holds
the key; the `#k=` receipt link of older checkouts carries the key itself (legacy).

| Attacker with the key can                      | Before                                                          | After                             |
| ---------------------------------------------- | --------------------------------------------------------------- | --------------------------------- |
| `dispute` the coin (freeze it for the arbiter) | yes                                                             | yes (the worse attack: unchanged) |
| co-sign a partial refund the merchant offered  | yes                                                             | yes                               |
| settle the payment early                       | presign a release, which the merchant then co-signs if it wants | submit the release directly       |
| steal funds / redirect any output              | no                                                              | no (outputs pinned)               |

An early settlement pays the merchant and the buyer's own refund script. An attacker cannot
profit, only make the buyer forgo its dispute window. The same attacker could already do more harm
with `dispute`, and could already store a release at the gateway that the merchant would
co-sign. Net: unchanged. (Treat the receipt code, and a legacy receipt link, as a secret, as before.)

## A malicious or compromised gateway server

- **Before**: the gateway stored the buyer's presigned release (`buyerReleasePsbt`) and could
  withhold it or drop it (liveness only; it cannot alter it, the merchant rebuilds and compares).
- **After** (new contract version): there is no relay. The buyer's browser builds, signs and
  submits straight to the operator; the gateway cannot delay or withhold the release. The server
  still learns the outcome from the watcher. This is a **small improvement** (one fewer thing a
  server can refuse).
- Contract versions: a malicious server cannot make a browser derive with artifacts it chooses. The
  browser looks the payment's contract version up in a registry of known versions bundled in the app
  and re-derives the address (an unknown version is blocked). A server that registers a new payment
  on the OLD version produces the old, secure 3-party release: a downgrade to the previous
  behaviour, not to anything weaker.

## Griefing

- **Merchant griefing the buyer** (never co-signing so the buyer cannot release early): removed.
  The merchant could only delay its own payment; this is a small buyer-side improvement.
- **Buyer griefing the merchant**: the buyer can release early, which only pays the merchant. It
  can still dispute or wait for `claim`, as before. The one residual: see the caveat.
- **Third parties**: cannot sign (they lack the buyer key); `claim` stays the only keyless
  settlement path and is unchanged.

## The merchant's lost veto: is there a legitimate reason to refuse?

A merchant could refuse a release when (a) it wants to cancel the order and return the money, or
(b) the coin is short of `amount`. For (a) it has `refund`, which it keeps; the merchant should
refund before the buyer settles, and the dashboard still offers Refund on a `paid` payment. A buyer
that wants to pay for an order the merchant cancelled cannot "force" the merchant to keep money it
can return out of band. For merchants that fulfil on `payment.paid` (the coin carries the whole
amount) nothing changes: a release only moves a paid payment to `released`.

## The one marginal difference (caveat, not a worsening)

A coin that is `funded` but below `amount` (underpaid by at most `4 x maxRenewFee`, at most 0.8 %)
keeps the payment out of `paid` (flag `underpaid`). Before, the buyer could only settle such a coin
after `claimAt` (by `claim`, which anyone may submit) because release needed the merchant. Now the
buyer can settle it immediately, shrinking the merchant's window to refund that coin before
`claimAt` to zero in the case of a buyer that races it. The merchant receives the same
`value - fee` it would receive after `claimAt` anyway, the shortfall is bounded at 0.8 % of the
amount and is the same band the contract already treats as paid on `claim`. A merchant must
already compare `paidAmount` with `amount` when it fulfils on `payment.released` for an underpaid
coin. Because the merchant gains money-in-hand earlier and its worst-case loss (0.8 %) is already
accepted by the contract and reachable today after `claimAt`, this is not a worsening of the
security model.

## Operator

Unchanged: the operator still evaluates the script (same `settle()`), and the leaf still
commits to the operator's tweaked key. The leaf has one user key instead of two, so the SDK's
`.send()` can sign it (the two-party limitation, R-P2-8, no longer applies to `release`).

## Contract versions and old payments

Changing a leaf changes every address, so a payment registered on the old artifacts stays on its
own contract (3-party release). Browsers must verify and spend a payment with that payment's own
artifacts, found in a committed registry by `contractVersion`; they never trust artifacts supplied
by the server. This is a prerequisite of the change, not a security change, and it also fixes the
pre-existing "address" mismatch of any payment created before a contract change. See
[../contract.md](../contract.md#contract-versions).

## Summary

| Party                      | Effect                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Merchant                   | unchanged (outputs identical; loses a veto it only used to delay); minimal timing caveat on underpaid coins |
| Buyer                      | slightly better (no dependency on the merchant being online to co-sign)                                     |
| Arbiter / gateway owner    | unchanged (fee output pinned; dispute path untouched)                                                       |
| Operator                   | unchanged                                                                                                   |
| Gateway server (malicious) | slightly better (no stored presignature to withhold)                                                        |
