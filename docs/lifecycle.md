# Payment lifecycle — statuses, the watcher and the tick

How a payment's status moves after the buyer registers (spec 7.4, 6.1). The server never signs
anything here: it **reads** the coins at the payment's two contract scripts from the Arkade
indexer and records what they show. Only values the indexer reported move a payment; the contract
stored at registration (params, scripts, leaves) says what they mean. The tick (`claim`, `bounce`,
`fallback`) and the renewal job (`renew`) also **submit** the spends no key is needed for, whose
outputs the script fixes ([Keyless spends](#keyless-spends-srclibbackendmutations-spendsts),
[The renewal job](#the-renewal-job)).

## Statuses and transitions

`ALLOWED` in `src/lib/payment-status.ts` (pure); every other pair is refused, staying put included.

| From                          | To                 | What moves it                                                                                                                |
| ----------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `created`                     | `awaiting_payment` | the buyer registers (`registerBuyer`, [checkout.md](checkout.md#server-register-the-buyer))                                  |
| `created`                     | `expired`          | the tick, past `expiresAt` (the link expired, no buyer registered); the merchant's "Cancel link" (`cancelPayment`)           |
| `awaiting_payment`            | `paid`             | the first funded coin carries the whole `amount` (below)                                                                     |
| `awaiting_payment`            | `expired`          | the tick, past `expiresAt` (the pay window ended), not paid                                                                  |
| `expired`                     | `paid`             | a late payment (the contract ignores the pay window; Review Focus 3)                                                         |
| `awaiting_payment`, `expired` | `refunded`         | the merchant `refund`s an **underpaid** coin (below), or it is bounced (flag `bounced`)                                      |
| `awaiting_payment`, `expired` | `released`         | an underpaid coin spent by `claim` after `claimAt` (or by `release`)                                                         |
| `awaiting_payment`, `expired` | `disputed`         | the buyer `dispute`s an underpaid coin (the contract allows it): handled as from `paid`, with no `payment.paid` before it    |
| `paid`                        | `released`         | the coin spent by `release` (buyer; contract `v1`: buyer + merchant) or `claim` (keyless, after `claimAt`)                   |
| `paid`                        | `refunded`         | the coin spent by `refund` (merchant), `partialRefund` (merchant and buyer, below), or `bounce` (flag `bounced`)             |
| `paid`                        | `disputed`         | the coin spent by `dispute` (buyer): the payment now follows the disputed coin (output 0)                                    |
| `disputed`                    | `resolved`         | the disputed coin spent by `arbitrate` (arbiter) or `fallback` (keyless, after `arbitrateBy`)                                |
| `disputed`                    | `refunded`         | the merchant concedes (`refund`: whole coin to the buyer, no fee) or both settle (`partialRefund`); no arbiter, no `verdict` |

`released`, `refunded` and `resolved` are terminal.

**`expiresAt` follows the status.** While `created` it is the payment link's deadline (the link
lifetime chosen at creation, [merchant.md](merchant.md)); when the buyer clicks "Pay {amount}"
(`registerBuyer`) it becomes registration + the pay window (`PAY_WINDOW_MINUTES`, default 10). Both
expiries emit `payment.expired`; neither binds the contract, so a coin after either is still paid.

**Partial refunds are `refunded`, with the amount recorded.** No new status: the payment is refunded to
the buyer by agreement, the rest going to the merchant and the gateway fee. `Payment.refundedAmount`
(`refunded_amount`, BigInt, null otherwise; `refundedAmount` in the merchant API and the checkout view)
is what the buyer received: the whole coin for `refund` / `bounce` (the coin's value as the indexer
reported it), the buyer's leg for `partialRefund` (`buyerAmountOf`, the sum of the outputs paying the
buyer's refund script in the Arkade transaction). It is written in the same compare-and-set as the
status, so the `payment.refunded` event (`data.refundAmount`, [merchant/webhooks.md](merchant/webhooks.md))
always carries it; a refund below `paidAmount` is partial. For a payment with line items the same write
records **which items** went back (`Payment.refundedItems`, `refundedItemsOf` in `mutations-sync.ts`):
every line in full for a `refund` / `bounce` whose coin covers the items' total, and for a `partialRefund`
the breakdown the merchant stored with its offer, kept only when it sums to exactly the buyer's leg read
from the transaction (`refundBreakdown`); otherwise null. It is the right model because the money
trail, the terminal state and the webhook are those of a refund; a separate status would add a state
machine branch for no behavioural difference. The watcher classifies `partialRefund` by its tap leaf (the
layouts are arbitrate's, so the leaf, not the outputs, tells them apart) on the open contract, the
disputed one, and (hand-signed) an underpaid unpaid payment. The merchant's stored offer
(`merchantRefundOffer`) is dropped, like the buyer's release, when the coin is renewed, disputed or the
payment settles. A partial refund where the buyer's leg is 0 (allowed by the script, not offered by the UI)
records `refundedAmount` 0.

**Compare-and-set.** `transition(paymentId, from, to, patch, guard?, { at?, flags? })`
(`src/lib/backend/mutations-sync.ts`) is `updateMany where { id, status: from }` with the patch; it
returns true only for the caller that won. Two overlapping ticks, or a tick and a sync, never both
apply a change (Review Focus 5): the loser stops working on that payment. `syncPayment` and
`runTick` return the `Transition`s they won (`{ paymentId, from, to, at, txid?, spend? }`).

**Webhook outbox.** The winning write runs in a database transaction that also adds `flags` (e.g.
`bounced`) and writes the status's `WebhookEvent` (`payment.paid`, `.disputed`, `.released`,
`.refunded`, `.resolved`, `.expired`; `awaiting_payment` has none) with the payment's data as of
the change, due at `at`. A crash or timeout cannot keep the status change without its event, a
lost compare-and-set writes none, and two racing runs write exactly one. The tick delivers due
events after the sync ([merchant/webhooks.md](merchant/webhooks.md)). `transition` takes a guard too: every transition the
watcher makes also requires the coin it saw (`coinOutpoint`; `null` for `→ paid`, so two runs that
saw different first coins cannot both record one). Non-status updates (expiry, renewal, underpaid
coin, `extraCoins`) are compare-and-set too, on `status` and `coinOutpoint` (and the previous
`extraCoins`). **A run that loses any compare-and-set stops for that payment**: it queues nothing,
judges no other coin and adds no flag of its own observations, since its view is stale (R-P2-28);
the flags tied to a write it already won (`underpaid`; `bounced` is written with its transition)
are still saved (R-P2-29). Flags
are added by compare-and-set on the stored set (`addFlags`).

## Funding: paid, underpaid, extra coins, bounce candidates (ruling R-P2-27)

Each coin at the open script is judged on its own, as the contract judges it: **funded** when
`amount − V ≤ RENEWALS × maxRenewFee` (`isFunded`, the `.ark`'s `funded`; `RENEWALS` = 4). The
first funded coin (oldest `createdAt`) becomes the payment's coin (`coinOutpoint`, `paidAmount` =
its value `V`, `vtxoExpiresAt`, its txid appended to `txids`):

- `V ≥ amount`, on a coin the merchant [can count on](#sound-coins) → **`paid`** (`paidAt` = the
  coin's `createdAt`). An overpaid coin is paid; the contract returns the surplus above 330 sats to
  the buyer on settlement.
- `V ≥ amount` on any other coin → recorded and followed, but the status stays `awaiting_payment`
  (or `expired`), with the flag `carries_asset` or `coin_at_risk`.
- `amount − 4·maxRenewFee ≤ V < amount` → **underpaid**: the status stays `awaiting_payment` (or
  `expired`), flag `underpaid`. The contract's tolerance is reserved for renewal fees, so a paid coin
  always has the whole budget as headroom. The contract cannot bounce such a coin; the merchant may
  `refund` it, and after `claimAt` anyone may `claim` it (the tick lists that claim): the payment
  then moves to `refunded` / `released`. A later full coin takes its place
  ([below](#replaced-coin)).

**Late payments.** The contract ignores the pay window, so a coin created after `expiresAt` still makes the
payment `paid`, with the flag `late` (in the API and in the `payment.paid` event): a shop with prices in
another currency must check them before it ships. Lateness is judged on the coin the buyer sent, never on
its renewal or on when the watcher saw it.

<a id="sound-coins"></a>

**A coin the merchant can count on.** Merchants ship on `payment.paid`, so the value is not enough
(`unsoundness`, `mutations-sync.ts`):

- **No Arkade asset** (`assets` in the indexer's answer, `[{ assetId, amount }]`; else
  `carries_asset`). The app's spend builders route no asset and the SDK's `.send()` throws on such a
  coin, so its release, claim, refund, dispute and verdict cannot be submitted from the app, while a
  custom client that routes the asset could still dispute it and wait for `fallback`. It never makes
  the payment `paid`; recovering it takes a person with such a client. (Renewals do route assets.)
- **Alive long enough** (else `coin_at_risk`): not swept, not unrolled, and at least
  `MIN_PAID_LIFETIME_MS` (**12 h**) before its batch expiry. Only a renewal keeps the coin alive
  through the dispute window; the renewal job runs every 15 minutes, up to 15 minutes late, one coin
  at a time, so 12 h is some 24 to 48 runs: enough to outlast a queue or an operator outage of a few
  hours. It equals the `renew_overdue` threshold, so nothing becomes `paid` on a coin already late
  for renewal. A coin with no expiry time reported counts as at risk: the job could not tell when to
  renew it.

A coin that was only close to expiry is renewed like any other (`renew` is listed inside
`renewalWindow`), and the run that finds the renewed coin moves the payment to `paid` (`paidAt` is
still the first coin's `createdAt`); the flag stays. What counts then is what the buyer paid
(`paidAmount`), so an underpaid coin is never promoted.

<a id="replaced-coin"></a>

**A coin that cannot pay is replaced.** Anybody who has the link can send a coin to the contract
address, so a recorded coin that cannot make the payment `paid` (underpaid, with an asset, at risk)
must not keep the buyer's money from counting. While the payment is unpaid, every run looks for
another unspent, sound coin with `V ≥ amount` at the open script; the oldest one becomes the
payment's coin in the write that makes it `paid` (compare-and-set on the old `coinOutpoint`):
`coinOutpoint`, `paidAmount`, `vtxoExpiresAt`, `txids` and `paidAt` are the new coin's, and the old
one becomes an extra coin (an unrolled one is no longer in Arkade and is not listed). `paidAt`,
`late` and the first `txids` entry come from the coin the buyer sent, also when the one found is its
renewal. Flags the old coin raised stay (flags are never cleared): on a `paid` payment `underpaid`
and `coin_at_risk` speak of that coin. Nothing is replaced while the recorded coin is settled by a
renewal that is not resolved yet, nor once the payment is `paid`. The same check runs before the refund
or claim of an unpaid payment's coin settles the payment: if the buyer's full coin is there, the
payment is `paid` by it instead. A disputed coin is followed, not replaced.

Every other **unspent** coin at the open script:

- funded → an **extra coin** (a second payment, or a coin a better one [replaced](#replaced-coin)): listed in
  `extraCoins` (`[{ outpoint, value }]`, shown to the merchant in the API, who may refund it before
  `claimAt`), flag `extra_coin`, and watched like the payment's coin (`renew` in the window, `claim`
  after `claimAt`). Its spends never move the payment's status. A payment with extra coins stays
  on the tick's watch list whatever its status, until they are gone (`extraCoins` back to null). The
  same checks apply: one with an asset raises `carries_asset`, a swept one `swept`, one under 12 h
  from expiry `renew_overdue`.
- not funded (an underpayment, each part of a split payment) → a `bounce` pending spend (Task 2.9
  submits it: the contract refunds it to the buyer).

`claim`, `bounce` and `fallback` are never listed for a coin that carries an asset, is swept or is
past its expiry: they would fail on every run and take one of the tick's 8 slots each. An unfunded
coin with an asset, which can therefore not be bounced, raises `unspendable`.

The watcher **never** lists `bounce` for the payment's own coin. If fee-paying renewals ever push
the payment's coin below the funded band and someone bounces it anyway, the payment moves to
`refunded` (from `paid`, `awaiting_payment` or `expired`) with flag `bounced` (the sats went back
to the buyer).

Other coins are judged only when the walk along the payment's coin (below) reached its end: an
unspent coin, or a settled payment. After an unfinished walk (the step limit, a renewal or a
transaction not indexed yet, an ambiguous renewal, an unclassified or unrolled spend) the next
coins of the chain may be the payment's own, so no coin is bounced and `extraCoins` is not
written in that run. Such a stop can repeat every run, so the money is still kept alive (R-P2-29):
every unspent coin at the payment's open and disputed scripts gets `renew` in its window, and
every unspent funded coin at the open script gets `claim` after `claimAt` unless the payment is
`disputed`, and every unspent coin at the disputed script gets `fallback` after `arbitrateBy` (the
arbiter's deadline has passed) if the buyer's output would be at least 330 sats, which the spend
needs: dust anybody sends there takes no slot of the tick.

Coins with a non-integer or non-positive value, or a malformed outpoint, are ignored.

## Following the coin

Once the payment has a coin (`paid`, `disputed`, or an underpaid `awaiting_payment`/`expired`),
the watcher follows `coinOutpoint` (at most 8 steps per run). A coin is spent when the indexer
reports `isSpent`, `spentBy`, `arkTxId`, `settledBy` or `isUnrolled` (`isCoinSpent`,
`src/lib/contract/spend.ts`: the one rule the watcher, the spend jobs and the browsers share):

- **unspent**: record `vtxoExpiresAt`; flag `swept` when the indexer reports it swept (the funds
  then need a batch swap to recover); list `claim` (past `claimAt`, not disputed), `fallback`
  (disputed, past `arbitrateBy`) and `renew` (within `renewalWindow` of expiry);
- **spent by an Arkade transaction** (`arkTxId`): fetch it (`getVirtualTxs`) and classify it with
  `classifySpend`, then transition (`settledAt = now` on a terminal status; `verdict` = `arbitrate`
  or `fallback` on `resolved`; `txids` gets the transaction). `dispute` moves `coinOutpoint` to the
  disputed coin (`<txid>:0`), drops the buyer's stored release (`buyerReleasePsbt`) and the merchant's
  stored refund offer (`merchantRefundOffer`) and the loop
  continues there. A spend that does not classify, or whose
  function does not move the current status, sets flag
  `unclassified` and leaves the status; a transaction the indexer does not return yet is retried
  next run;
- **settled by a batch** (`settledBy`, a renewal): the new coin with the same script in that
  commitment, at most `maxRenewFee` smaller, becomes `coinOutpoint` (`vtxoExpiresAt`,
  `lastRenewedAt` updated; the status stays). The buyer's stored release spent the old coin, so
  `buyerReleasePsbt` and `merchantRefundOffer` are cleared with it: the pay page offers "Confirm the order"
  again, and the merchant must offer the partial refund again. When an extra coin was renewed in the same
  commitment, each old coin is paired with its own renewal (`renewalOf`: a candidate carries the
  same assets, as the covenant demands, and is kept only if the other renewed coins can still be
  paired; one of exactly the old value wins, since renewals in the window are free; equal values are
  interchangeable). Only batch
  outputs of the commitment count (not preconfirmed coins, which list their ancestors'
  commitments), and only those that could be the renewal of a coin the commitment settled at the
  script: anybody can land a coin there in the same commitment, and one that fits no settled coin
  (e.g. dust) is a stranger's and is ignored here (it is judged below like any other coin). If a
  renewal is missing or the coins could still swap roles (candidates of different values, none
  exact), the walk stops with flag `ambiguous_renewal` (an unfinished walk, above);
- anything else (e.g. unrolled): left as it is.

## Flags

`flags` (column `flag`): a sorted, comma-separated set (`src/lib/payment-flags.ts`), never cleared;
exposed as an array in the merchant API. The merchant dashboard shows each one with an explanation that
depends on the payment's status (`flagText`, `src/lib/payment-flag-text.ts`)
([merchant.md](merchant.md#payments-dashboard)); nothing alerts anyone today.

| Flag                | Set when                                                                                                                               |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `underpaid`         | the payment's coin is funded for the contract but short of `amount`                                                                    |
| `carries_asset`     | a funded coin of the payment carries an Arkade asset, which the app cannot spend: never `paid` on it ([above](#sound-coins))           |
| `coin_at_risk`      | the payment's coin arrived swept, unrolled, or less than 12 h from its batch expiry: `paid` only once renewed ([above](#sound-coins))  |
| `late`              | the payment was paid by a coin created after its pay deadline (`expiresAt`); written with the transition, so `payment.paid` carries it |
| `extra_coin`        | other funded coins sit at the payment's address (`extraCoins`)                                                                         |
| `bounced`           | the payment's own coin was bounced back to the buyer                                                                                   |
| `swept`             | the operator swept the batch of the payment's coin or of an extra coin                                                                 |
| `unclassified`      | a spend of the payment's coin did not match a function that moves its status                                                           |
| `no_watch_data`     | the payment has no stored `disputeScript`/`contractLeaves`: it cannot be watched                                                       |
| `ambiguous_renewal` | the payment's coin was renewed with another coin and their renewals cannot be told apart                                               |
| `renew_fee`         | the operator charged for a renewal the job submitted: the coin was **not** renewed (below)                                             |
| `renew_overdue`     | a coin listed for `renew` has less than 12 h to its batch expiry: it is about to be swept                                              |
| `unspendable`       | a keyless spend of one of its coins never goes (the builder refuses it, or it is the bounce of a coin with an asset): ask a person     |
| `spend_failing`     | a `claim`, `bounce` or `fallback` of one of its coins failed 8 runs in a row (still retried)                                           |

### `classifySpend(contract, coin, spend)` (`src/lib/contract/classify.ts`)

`contract` is what the payment stored (`params`, `openScript`, `disputeScript`, `leaves`); `coin`
the indexer's view of the spent coin; `spend` either `{ kind: "arkade-tx", psbt }` or
`{ kind: "batch", successors }`. Returns `release | claim | refund | partialRefund | dispute | bounce |
renew | arbitrate | fallback`, or `unknown`.

- **Arkade transaction.** `release` and `claim` have identical outputs on every contract version (so do `refund` and
  `bounce`): the **tap leaf** tells them apart. The transaction's input that spends the coin's
  checkpoint (`coin.spentBy`) reveals the leaf, which is the contract leaf itself; it must equal one
  of the payment's stored leaves of the coin's contract (open: `release`, `claim`, `refund`,
  `partialRefund`, `dispute`, `bounce`; disputed: `arbitrate`, `partialRefund`, `refund`, `fallback`;
  `arbitrate` and `partialRefund` share their layouts, so only the leaf tells them apart). The outputs must then have
  that function's layout (payout scripts in order, then the `OP_RETURN` extension and the P2A
  anchor, [contracts/README.md](../contracts/README.md)); the transaction id must be the coin's
  `arkTxId`.
- **Batch.** `renew` is an intent, not an Arkade transaction: the coin is `settledBy` a commitment
  and a coin with the same script appears in it (`renewalOf`).

Fixtures: the real spends in `src/lib/contract/__fixtures__/` (see
[contract/spike-findings.md](contract/spike-findings.md#fixtures-srclibcontract__fixtures__)).

## What is stored for watching (R3)

At registration `registerBuyer` stores, besides `contractAddress` and `contractParams`,
`disputeScript` and `contractLeaves` (JSON: function → leaf hex for both contracts, from
`deriveContract`). The watcher never derives: the open script is
`addressToScript(contractAddress)`. A payment without the stored disputed script and leaves (one
registered before these columns existed) is flagged `no_watch_data` and not watched.

## The tick

`runTick(now)` (`src/lib/tick.ts`), served by `GET /api/internal/tick`:

1. Sync the open payments: `awaiting_payment`, `paid`, `disputed`, `expired` payments with a
   contract until their `arbitrateBy` (late payments), `expired` payments with a coin (an
   underpaid one: until it settles), and any payment with `extraCoins`. Their
   open and disputed scripts, deduplicated, go to the indexer in batches of **≤ 200 scripts per
   `getVtxos` call** (`SCRIPTS_PER_CALL`); a
   failed batch skips its payments until the next run; a payment that throws is logged and skipped
   (both reported in `skipped`). The sync is time-boxed (`syncWithin`, `SYNC_BUDGET_MS`, 25 s):
   chunks of `SYNC_CHUNK` (25) payments, four at a time, so that even a chunk of slow walks (a
   transaction read per payment) ends within about 3 s of the deadline; a chunk still unanswered
   5 s after it is given up. Two chunks of payments that have a coin for each chunk of unpaid
   checkouts, each kind from a random starting point (`syncOrder`, `src/lib/sync-order.ts`), so
   a flood of unpaid checkouts cannot hold back the payments with money in them. Payments a run
   does not reach, or gives up, count as `skipped`.
2. Then three steps **at the same time**, each with its own budget from the start of the run, so
   none starves another:
   - submit the `claim`, `bounce` and `fallback` spends the sync listed (`submitPendingSpends`,
     below; 45 s). Renewals are not the tick's: the renewal job submits them
     ([below](#the-renewal-job));
   - deliver the due webhook events (`deliverDue(now)`, [merchant/webhooks.md](merchant/webhooks.md)),
     a rolling pool shared out between merchants, until none is due (no attempt started past 40 s): those of this run, those the
     public sync (or the renewal job) wrote since the last run, and due retries;
   - expire unpaid checkouts (`expireStale`): `created`/`awaiting_payment` past `expiresAt` →
     `expired`, oldest deadline first, each by compare-and-set with its `payment.expired` event, at
     most `MAX_EXPIRED_PER_RUN` (2,000) and none started past 45 s; the rest wait for the next run.
     It runs **after** the sync, so a payment that just arrived is paid, not expired. A payment the
     sync skipped in this run is not expired: its coins are unknown.
3. Deliver the events the expiries wrote, if there is time left (else the next run does).
4. Report `{ watched, transitions, pending, spends, webhooks }` (`webhooks`: attempted, delivered,
   retrying, failed, noEndpoint, held). `pending` lists the keyless spends due: `bounce` (unfunded coins
   other than the payment's), `claim` (the payment's coin unless disputed, and extra coins, past
   `claimAt`), `fallback` (`disputed`, past `arbitrateBy`), `renew` (any of these coins within
   `renewalWindow` of its expiry). `spends` is what this run did with each claim, bounce and
   fallback (outcomes below). The route answers counts only:
   `{ watched, transitions, pending, spends: { <outcome>: n }, webhooks }`.

### Keyless spends (`src/lib/backend/mutations-spends.ts`)

`submitPendingSpends(pending, { deadline, ports? })` (the tick) and `renewPending(pending,
{ deadline, ports? })` (the renewal job) build each pending spend from the payment's **stored**
contract (`contractParams`, the open script from `contractAddress`, `disputeScript`, the stored
artifacts) with `buildSpend` ([contract.md](contract.md#spend-builders)) and submit it with no key
(`submitUnsigned`): the operator runs the script and cosigns, so the script, not the gateway,
decides who is paid. The public `/sync` lists spends but never submits them. A `claim` can also be
submitted from a browser (**Claim now** on the merchant's payment page, **Pay the merchant now** under Advanced on the pay page,
`useClaimCoin`), so collecting does not depend on the tick.

- **Fresh coin first.** Each coin is read again from the indexer by outpoint
  (`getVtxos({ outpoints })`). Already spent (or unknown) → `duplicate`, nothing submitted; swept
  or past its batch expiry → `skipped` (flag `swept` is the watcher's). Its script decides the
  contract: open or disputed script of the payment, anything else → `refused`.
- **Rules enforced again.** `bounce` is refused for the payment's own coin (`coinOutpoint`) and,
  by the builder, for any funded coin; `claim` only at the open script, `fallback` only at the
  disputed one. A spend the builder refuses (e.g. a `fallback` whose buyer output would be below
  dust) is `refused`, never submitted, and flags the payment **`unspendable`**: it would be
  refused on every run, so it needs a person.
- **Duplicates are no-ops.** Identical entries are merged; two overlapping runs may still submit
  the same spend: the operator's "already spent" / "not found" / "duplicated offchain tx" answers
  (`isDuplicateSpendError`) make it a `duplicate`, never an error, logged at info with the
  operator's reason (so a change in its wording shows up). Nothing retries within a run.
- **Isolated.** Every spend runs in its own `try`: an operator or network error is logged and
  reported as `failed` (a later run lists it again), the others go on. Neither job throws because
  of a spend.
- **Tick: cap.** One by one, until `MAX_TX_SPENDS_PER_RUN` (8) were **submitted** (an attempt that
  submits nothing does not count), none started past `SPEND_BUDGET_MS` (45 s from the start of the
  run; the tick's `maxDuration` is 60 s); the rest is `deferred`. `renew` entries are ignored.
- **Tick: fair order.** Spends that cannot succeed must not hold back the others, so the tick takes
  them from three queues, two, one and one at a time: settlements (`fallback`, then `claim`) never
  attempted, by turns between merchants; settlements attempted before, least recent first; bounces,
  a new one and a retried one in turn. The last attempt of each spend is a `SpendAttempt` row, written before the
  attempt (so a run that dies in one also loses its turn) and pruned after 30 days.
- **Failing spends.** The same row counts the failures in a row: the coin cannot be spent any more
  (`skipped`) or the operator refused the spend (`failed`); `submitted` and `duplicate` reset it. From
  `FAILING_AFTER` (8, about two hours of ticks) the payment is flagged **`spend_failing`**; the spend
  keeps its turn among the retries. An outage counts against no spend: an unreachable operator (5xx,
  429, network), indexer or database never does, nor does a run in which the operator refused
  three payments or more and accepted none. Flags are never removed, so the dashboard shows
  `spend_failing` only while the payment has not settled (`liveFlags`, `src/lib/payment-flags.ts`).
- **Renewal fee (R-P2-7).** Renewals happen only inside `renewalWindow` (default 24 h), where
  mutinynet charges no intent fee. The pinned SDK (0.5.20) refuses any renewal the operator
  charges for; the renewal is then not made: outcome `renew_fee`, flag `renew_fee` on the payment
  and a warning in the log. The coin still has to be renewed before it expires (by hand, or once
  the SDK pays fees within `maxRenewFee`); `renew_overdue` follows if it is not.

| Outcome     | Meaning                                                                                  |
| ----------- | ---------------------------------------------------------------------------------------- |
| `submitted` | accepted by the operator (`txid`: the Arkade transaction, or the renewal's commitment)   |
| `duplicate` | the coin was already spent or gone, or the same transaction was already submitted        |
| `skipped`   | swept, past its expiry, or (renewal) held while the tick spends the coin                 |
| `refused`   | the contract or a rule above forbids it: never submitted (flag `unspendable` if builder) |
| `renew_fee` | the operator charges for the renewal: not renewed, flag `renew_fee`                      |
| `failed`    | the operator or the network failed, or the renewal was aborted out of time               |
| `deferred`  | not attempted (cap or deadline): a later run lists it again                              |

What a spend did is recorded by the next sync, which sees it on the indexer and classifies it
(`claim` → `released`, `fallback` → `resolved`, a renewal → the new coin; a `bounce` of another
coin changes nothing).

**Schedule.** `vercel.json` `schedules.payment-tick`: every 15 minutes, path target
`/api/internal/tick`, `requestMethod: "GET"` (Vercel Schedules; a path target rather than a private
function target so the route stays callable by hand and in tests). The route requires
`Authorization: Bearer ${CRON_SECRET}` (`isCronAuthorized` in `src/lib/cron-auth.ts`;
`cronSecret()` in `src/lib/config.ts`: unset or shorter than 16 characters refuses every call),
compared in constant time, and answers with counts only. Every 5 minutes needs a Pro plan with a smaller `jitter` (Hobby:
at most every 15 minutes, 15-minute jitter). `maxDuration` 60 s.

## The renewal job

A renewal is an intent that waits for the operator's next batch (14–61 s on mutinynet), too long
for the tick's budget, so renewals have their own route and schedule (R-P2-31):
`runRenewals(now)` (`src/lib/renew.ts`), served by `GET /api/internal/renew`.

1. The tick's sync over the same payments (`watchedRows`, `syncWithin`, within 60 s): transitions are
   compare-and-set as in the tick, so the two jobs overlap safely; the webhook events it writes
   are delivered by the next tick; it expires no checkout.
2. `renewPending(pending, { deadline: start + RENEW_BUDGET_MS })`: each coin listed for `renew`,
   **one intent per coin**, at most `RENEW_CONCURRENCY` (8) in flight, none started past
   `RENEW_BUDGET_MS` (240 s, the rest `deferred`). Order (`renewalOrder`), on each coin's expiry
   read again from the indexer: coins less than 12 h from expiry first, then the others, nearest
   expiry first; within each of the two, a merchant's coins beyond `RENEWALS_PER_MERCHANT` (4) wait
   for everyone else's, then use the time left. One start in four goes to a coin whose last renewal
   failed (its `SpendAttempt` row), so it keeps a turn without going first every run. A renewal is
   aborted after `RENEW_TIMEOUT_MS` (90 s), and its slot is freed at most 30 s later even if it
   never answers, so hung renewals cannot stop the job. Concurrent intents of the keyless client are independent (own
   signing session, event stream and abort in the SDK), but two coins of the **same payment** are
   never renewed at the same time: in one commitment the watcher might not tell them apart
   (`ambiguous_renewal`). Those in flight are aborted at the deadline (outcome `failed`, "aborted, out
   of time"): the SDK deletes an intent aborted before the batch's forfeits and finishes one
   already forfeiting, which is what the 60 s left to `maxDuration` (300 s) is for. A coin the tick
   is also spending (`claim`, `bounce` or `fallback` listed) is held (`skipped`) unless it is less
   than 12 h from expiry, so the two do not race for it while there is time.
3. Report `{ watched, transitions, pending, renewals }`; the route answers
   `{ watched, transitions, renewals: { <outcome>: n } }`.

Two overlapping runs (a slow run past the next 15-minute mark) may register the same coin twice:
the second is refused by the operator (a `duplicate` or a `failed`), never spent twice.

**`renew_overdue`.** Every sync (tick, renewal job, public `/sync`) flags `renew_overdue` on a
payment with a coin listed for `renew` that has less than `RENEW_OVERDUE_MS` (12 h) left to its
batch expiry: a successful renewal replaces the coin with a fresh one, so such a coin has missed
half of its default 24 h window. It is an alert for the dashboards (nothing escalates further
yet); the coin is swept if nobody renews it.

**Schedule.** `vercel.json` `schedules.payment-renew`: every 15 minutes, path target
`/api/internal/renew`, `requestMethod: "GET"`, the same `CRON_SECRET` check as the tick.
`maxDuration` 300 s (Pro).

## The prune job

`runPrune` (`src/lib/prune.ts`), served by `GET /api/internal/prune` (`CRON_SECRET`, same check as the
tick; `vercel.json` `schedules.database-prune`, hourly): deletes ended `rate_limit` rows, expired
challenges and old signed requests that are not evidence ([data.md](data.md#retention)), in batches of
1,000, one table after the other, until none is left or 40 s have passed (`maxDuration` 60 s). A table
that fails is logged and left to the next run. Answers `{ rateLimits, challenges, signedActions }`.

## Sync one payment now

`GET` or `POST /api/pay/[id]/sync` (public, no input but the id; the proxy lets this `POST`
through unsigned): the same logic as the tick for one payment (`syncPublicPayment` →
`syncPayment`), rate-limited to 30 calls per minute per client IP (per payment without an IP
header). Answers `{ id, status }` and nothing else; 404 for an unknown id, 429 over the limit. A
transition it wins writes its webhook event like the tick's; the next tick delivers it.

## End-to-end check

`pnpm e2e:happy` (`scripts/e2e-happy-path.ts`) runs the whole lifecycle on mutinynet against a
throwaway embedded Postgres (:5436) and `next dev -p 3200` it starts and stops itself, with
`DISPUTE_WINDOW_DAYS` / `ARBITRATION_DAYS` shortened to 240 s / 90 s (below the app's bounds:
`NEXT_PUBLIC_ALLOW_TEST_TIMING=true`, [contract.md](contract.md#timing-bounds)). Over HTTP, as the users do:
the admin signs the fee settings, the merchant registers, logs in (challenge–response), signs its
payout address and webhook (a local receiver on :3201) and creates an API key; seven 2,000-sat
payments are created, registered by fresh buyer keys and verified with `verifyPaymentContract`,
then funded from a test wallet (`E2E_KEYS`, default `spike/.keys.json`). The tick does the rest:

| Payment | Leg                                                                            | Asserted                                                                                                 |
| ------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| P1      | buyer `submitRelease` (buyer + operator, no merchant action)                   | `paid` → `released`; `payment.paid` and `payment.released` webhooks pass `verifyPaymentEvent`            |
| P2      | nothing: after T the tick submits `claim`                                      | `released`, `payment.released` verified                                                                  |
| P3      | a 400-sat coin (not funded)                                                    | the tick bounces it                                                                                      |
| P4      | merchant `submitRefund`                                                        | `refunded`                                                                                               |
| P5      | buyer `dispute`, merchant refunds the disputed coin                            | `disputed` → `refunded`                                                                                  |
| P6      | buyer `dispute`, nobody arbitrates: after T2 the tick submits `fallback`       | `disputed` → `resolved`                                                                                  |
| P7      | merchant offers a partial refund (signs first), buyer rebuilds it and co-signs | `paid` → `refunded`, `refundedAmount` = the buyer's leg; `payment.refunded` verifies with `refundAmount` |

The app builds into its own `.next-e2e/` (`NEXT_DIST_DIR`, gitignored), so a developer's `next dev`
on `.next` can keep running, and inherits only the shell variables it needs to run (`PATH`, home and
temp directories, `SystemRoot`, `NODE*`, pnpm/corepack), never the developer's secrets or
`DATABASE_URL`. On exit, on an error and on Ctrl+C (SIGINT/SIGTERM) the same cleanups run: stop
`next dev` and wait for it to exit, restore `tsconfig.json` and `next-env.d.ts` (which `next dev`
rewrites), close the webhook receiver, stop Postgres.

`--write-fixtures` writes the spends to `src/lib/contract/__fixtures__/` (final contract, every
parameter known), which `classifySpend`'s tests then classify. It spends about 12,400 sats
(outputs land at the test keys' default addresses).

### Dispute path (`pnpm e2e:dispute`)

`scripts/e2e-dispute.ts` (Postgres :5438, `next dev -p 3202`, webhooks :3203, `.next-e2e-dispute/`;
windows 300 s / 150 s; about 4,000 sats) covers the dispute outcomes. Details:
[contract/dispute.md](contract/dispute.md#end-to-end-check).

| Payment | Leg                                                                                    | Asserted                                                                                                  |
| ------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| D1      | buyer `dispute` + reason, three chat messages, arbiter verifies and `arbitrate` 70/30  | `paid` → `disputed` → `resolved`; outputs `[merchant, buyer, fee]`; `payment.disputed`/`.resolved` verify |
| D2      | buyer `dispute`, nobody arbitrates: after T2 the tick submits `fallback`               | `resolved`; outputs `[buyer V − F, fee F]`                                                                |
| D3      | buyer `dispute`, merchant offers a partial refund of the disputed coin, buyer co-signs | `disputed` → `refunded`, `refundedAmount`; outputs `[merchant, buyer, fee]`; `payment.refunded` verified  |

## Known limits

- **Late coins are not discovered.** A coin sent to the contract address after the payment reached
  a terminal status (`released`, `refunded`, `resolved`), or after it left the tick's watch list
  (e.g. an `expired` payment past its `arbitrateBy`), is never read by the watcher: nothing lists a
  `bounce` or `claim` for it, nobody renews it, and the operator sweeps it at its batch expiry.
- **`ambiguous_renewal` stops the walk.** When renewals cannot be paired with their old coins, the
  watcher stays at the old `coinOutpoint` (already spent) and moves nothing for that payment until
  the ambiguity is resolved.

## Resource → endpoint → backend

| Resource         | Endpoint                                  | Backend                                                                                                               |
| ---------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Tick             | `GET /api/internal/tick` (`CRON_SECRET`)  | `runTick` (`src/lib/tick.ts`) → `watchedRows`, `syncRows`, `transition`, `deliverDue`, `submitPendingSpends`          |
| Renewal job      | `GET /api/internal/renew` (`CRON_SECRET`) | `runRenewals` (`src/lib/renew.ts`) → `watchedRows`, `syncRows`, `renewPending`                                        |
| Prune            | `GET /api/internal/prune` (`CRON_SECRET`) | `runPrune` (`src/lib/prune.ts`) → `mutations-prune.ts`                                                                |
| Sync one payment | `GET`/`POST /api/pay/[id]/sync` (public)  | `syncPublicPayment` (`mutations-sync.ts`); lists spends, submits none                                                 |
| Keyless spends   | operator `submitTx`/`finalizeTx`, intents | `submitPendingSpends`, `renewPending` (`mutations-spends.ts`) → `buildSpend`, `submitUnsigned` (`spend.ts`)           |
| Indexer          | operator `getVtxos`, `getVirtualTxs`      | `getIndexer()` (`src/lib/ark/indexer.ts`, 20 s timeout per read); a spend's coin by outpoint through the spend client |

## Entities

`Payment` columns the watcher writes: `status`, `paidAt`, `paidAmount` (BigInt, the payment's
coin's value; a number in the API), `coinOutpoint`, `extraCoins` (JSON), `vtxoExpiresAt`,
`lastRenewedAt`, `settledAt`, `verdict` (`arbitrate` | `fallback`), `refundedAmount` (BigInt, on `refunded`), `refundedItems` (JSON, with it), `txids` (JSON
array: the funding coin's txid, then each Arkade transaction that spent the payment's coin),
`flags` (column `flag`, above). It clears `buyerReleasePsbt` and `merchantRefundOffer` when the coin moves. It reads `contractAddress`, `contractParams`, `disputeScript`,
`contractLeaves`, `claimAt`, `arbitrateBy`. Each transition with an event type also writes a
`WebhookEvent` row (the outbox, [merchant/webhooks.md](merchant/webhooks.md#entities-and-mechanics)).

## Environment

`CRON_SECRET` (random, ≥ 16 characters; all three jobs). `SIGNED_ACTION_RETENTION_DAYS` (90). The indexer is the operator's
(`NEXT_PUBLIC_ARK_OPERATOR_URL`).
