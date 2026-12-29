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
from the transaction (`refundBreakdown`); otherwise null. On a payment priced in a currency the entries are
`{ index, value }` in cents: every line when the coin covers the contract's `amount`, and a partial breakdown only
when `satsForPart` of its total is the buyer's leg. A stored breakdown that is malformed, mixed or in the wrong unit
records null and never stops the transition. It is the right model because the money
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
coin, `extraCoins`, `disputedExtras`) are compare-and-set too, on `status` and `coinOutpoint` (and the previous
value). **A run that loses any compare-and-set stops for that payment**: it queues nothing,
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
  (or `expired`), with the flag `carries_asset`, `coin_at_risk` or `unrolled`.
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

For a priced payment the tick also stores what a late one was worth: a signed rate (`fixRate`) in `late_rate`
(`src/lib/backend/late-rate.ts`). It decides nothing and is never part of the transition:

- **Which rows.** Priced, flagged `late`, `late_rate` null, and their `payment.paid` event (written with the
  transition, so it dates the detection) less than an hour old (`LATE_RATE_WINDOW_MS`). So one mechanism covers
  whichever sync found the money: the tick, the renewal job or the public sync, which therefore never waits for
  the oracle. The rate is thus read up to a tick after a detection outside the tick, and carries its own date.
  After an hour (the oracle down all along) none is taken: a later price is not what it was worth then.
- **Cost.** One read per currency per run, at most 5 s of the tick (`LATE_RATE_BUDGET_MS`), beside the three
  steps and waited for only at the end. A failure leaves the flag alone and the next run tries again.
- **Written once** (`late_rate IS NULL`), by raw SQL, so `updated_at` does not move.
- **Shown** only in the merchant's payment detail ([merchant.md](merchant.md#late-worth)), not in the public API
  or webhooks.

<a id="sound-coins"></a>

**A coin the merchant can count on.** Merchants ship on `payment.paid`, so the value is not enough
(`unsoundness`, `mutations-sync.ts`):

- **No Arkade asset** (`assets` in the indexer's answer, `[{ assetId, amount }]`; else
  `carries_asset`). The app's spend builders route no asset and the SDK's `.send()` throws on such a
  coin, so its release, claim, refund, dispute and verdict cannot be submitted from the app, while a
  custom client that routes the asset could still dispute it and wait for `fallback`. It never makes
  the payment `paid`; recovering it takes a person with such a client. (Renewals do route assets.)
- **Still in Arkade** (else `unrolled`): a coin put on-chain is never renewed back, so it never makes the
  payment `paid`.
- **Alive long enough** (else `coin_at_risk`): not swept, and at least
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
one becomes an extra coin (an unrolled one is no longer in Arkade: it is flagged `unrolled`, not listed). `paidAt`,
`late` and the first `txids` entry come from the coin the buyer sent, also when the one found is its
renewal. Flags the old coin raised stay (flags are never cleared): on a `paid` payment `underpaid`
and `coin_at_risk` speak of that coin. **`unrolled` may not**: a coin can be put on-chain after it made the payment
`paid`, so there the flag speaks of the old coin, of an extra one or of the payment's own. Nothing is replaced while the recorded coin is settled by a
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

<a id="disputed-extras"></a>

**A second coin the buyer also disputed.** A buyer who paid twice can report a problem with each coin, or only with
the extra one. Every **funded**, unspent coin at the **disputed** script other than the payment's own gets `renew` in its
window and `fallback` after `arbitrateBy`, whatever the payment's status and also after it settled, until the coin is
gone. Its spends move nothing of the payment: no status, `verdict`, `refundedAmount`, `txids` or webhook. An unfunded
one is a stranger's and is ignored. One with an asset is renewed but gets no `fallback` (`carries_asset`); one swept or
put on-chain is flagged and let go.

- **Remembered in `disputedExtras`** (JSON `["txid:vout"]`, null when none), which keeps the payment on the watch list and
  gives `storedSpends` its coins. Not in `extraCoins`: that is a public field, of coins at the open script, which
  the merchant is told will be claimed.
- **Written** by compare-and-set and without moving `updatedAt`, except when the payment settles: then what that run
  knows of goes in the transition's own write, so a crash in between does not lose it.
- **An empty list** (`[]`) means "read the coins again": it is written when a payment settles on a
  [partial read](#crowded-addresses) that showed no such coin, and by the migration. It goes once the coins are read. Only
  an address with more unspent coins than can be read in 4 seconds, at most 5,000, keeps it for longer than an indexer's
  bad moment. The tick bounces them a few at a time, so whoever holds that one place keeps those sats locked there (over
  1.6 million for 5,000 coins, fewer when the indexer is slow) and has to send them again.
- **Dropped** only when seen spent by an Arkade transaction, renewed into a coin that is here, put on-chain or swept.
  One the indexer does not show, or whose renewal is not indexed, stays: if that never changes it costs one place
  on the list, and no money.
- **An extra coin just disputed**, whose new coin is not indexed yet, is remembered from its transaction. While the indexer
  does not return that transaction either, the coin stays in `extraCoins`. If it never does, and shows no coin
  it made at the payment's scripts, the payment keeps one place and one more read a run, and `extraCoins` still lists it.
- **An extra coin just renewed or spent** stays in `extraCoins` in the same way while the indexer shows neither its renewal
  (or not yet all of those renewed in the same commitment) nor the transaction that spent it. Its successor then replaces it.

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
  `buyerReleasePsbt` and `merchantRefundOffer` are cleared with it: the merchant must offer the partial
  refund again. When an extra coin was renewed in the same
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
- **put on-chain** (`isUnrolled`, with no Arkade spend or renewal before it: `isStranded`,
  `src/lib/contract/spend.ts`): flag `unrolled`, the status stays and no spend is listed, now or later: the
  payment leaves the renewal job's list (`coinDueAt` null). Only the merchant and the buyer together can move the
  coin ([contract.md](contract.md#what-the-contract-cannot-enforce)). The walk counts as unfinished, so other coins
  at the scripts are still renewed and settled. A funded extra coin put on-chain raises the same flag and leaves
  `extraCoins` or `disputedExtras`; dust does not. If the coins cannot be read, the stored spends of such a coin end as `duplicate`
  (the spend job reads the coin first): nothing is submitted and nothing counts toward `spend_failing`;
- anything else: left as it is.

## Flags

`flags` (column `flag`): a sorted, comma-separated set (`src/lib/payment-flags.ts`), never cleared;
exposed as an array in the merchant API. The merchant dashboard shows each one with an explanation that
depends on the payment's status (`flagText`, `src/lib/payment-flag-text.ts`)
([merchant.md](merchant.md#payments-dashboard)); nothing alerts anyone today.

**`extra_coin`** stays when the extra coin does not: `extraCoins` is empty once each was refunded, claimed, disputed or put
on-chain (which also raises `unrolled`), and it still lists one that is swept or carries an asset, which the app cannot refund.
The only refund that then works is the payment's own, so the merchant is asked for one ("Paid twice") only when an
extra coin can go back. The payment's page holds each listed coin against the network (`extraPayments`,
`src/lib/merchant/extra-payments.ts`):

| The network shows it                                            | The page                                                                           |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| live at the open script                                         | asks for its refund                                                                |
| live at the disputed script (`extrasUnderReview`; never listed) | "under review", with its refund                                                    |
| swept, expired, with an asset, on-chain                         | "cannot be refunded from here", button disabled, not to refund the payment instead |
| paid out or given back                                          | drops it, whatever the gateway still lists                                         |
| not read yet, or its spend cannot be read                       | "not checked", button disabled                                                     |

A live extra coin beside no other funded coin that is live or ended (the payment's own is swept, on-chain or carries an
asset) is also "cannot be refunded from here": `pickExtraCoin` would refuse it, as it may be the payment itself.

A list row has the flags only: beside `carries_asset` or `swept` it says "Check the extra payment".

| Flag                | Set when                                                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `underpaid`         | the payment's coin is funded for the contract but short of `amount`                                                                                                |
| `carries_asset`     | a funded coin of the payment carries an Arkade asset, which the app cannot spend: never `paid` on it ([above](#sound-coins))                                       |
| `unrolled`          | a funded coin of the payment (its own or an extra one) was put on-chain, which anybody can force: only the merchant and the buyer together can move it (above)     |
| `coin_at_risk`      | the payment's coin arrived swept, or less than 12 h from its batch expiry: `paid` only once renewed ([above](#sound-coins))                                        |
| `late`              | the payment was paid by a coin created after its pay deadline (`expiresAt`); written with the transition, so `payment.paid` carries it                             |
| `extra_coin`        | other funded coins sit at the payment's address (`extraCoins`)                                                                                                     |
| `bounced`           | the payment's own coin was bounced back to the buyer                                                                                                               |
| `swept`             | the operator swept the batch of the payment's coin or of an extra coin, disputed or not                                                                            |
| `unclassified`      | a spend of the payment's coin did not match a function that moves its status                                                                                       |
| `no_watch_data`     | the payment has no stored `disputeScript`/`contractLeaves`: it cannot be watched                                                                                   |
| `ambiguous_renewal` | the payment's coin was renewed with another coin and their renewals cannot be told apart                                                                           |
| `renew_fee`         | the operator charged for a renewal the job submitted: the coin was **not** renewed (below)                                                                         |
| `renew_overdue`     | a coin listed for `renew` has less than 12 h to its batch expiry: it is about to be swept                                                                          |
| `unspendable`       | a keyless spend of one of its coins never goes (the builder refuses it, or it is the bounce of a coin with an asset): ask a person                                 |
| `spend_failing`     | a `claim`, `bounce` or `fallback` of one of its coins failed 8 runs in a row (still retried)                                                                       |
| `unreadable`        | its coins could not be read whole for 8 ticks in a row, usually an address somebody filled with coins ([above](#crowded-addresses))                                |
| `altered`           | the stored order is not the one the payment was created with ([data.md](data.md#sealed-payments)): the status still follows the money, its webhook events are held |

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

1. Sync one **page** of the watch list ([below](#which-payments-a-run-takes)): at most `TICK_PAGE`
   (2,000) payments, in the page's order. The sync is time-boxed (`syncWithin`, `SYNC_BUDGET_MS`,
   25 s): chunks of one kind each, 25 payments with money (they may read a transaction each) or 100
   without (200 scripts, one call), four at a time, each loaded when its turn comes, none started
   past the deadline and none waited for more than 5 s after it.
   A chunk takes at most 20 s, its reads 14 of them, so the payments read in time are always synced; one
   payment's walk takes at most 8 s. Payments not read are `skipped` and stay due
   ([crowded addresses](#crowded-addresses)).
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
     It runs **after** the sync, so a payment that just arrived is paid, not expired. A payment with a
     contract is expired only when a sync has read its coins since its deadline (`last_synced_at`
     not before `expires_at`): until then a coin may be there, unseen.
     After 24 h (`EXPIRE_UNREAD_AFTER_MS`) it is expired all the same: a coin found later still makes it paid.
3. Deliver the events the expiries wrote, if there is time left (else the next run does).
   Beside step 2, without holding it or step 3 back, `recordLateRates` stores what the late priced payments were
   worth ([late payments](#statuses-and-transitions), above); the run waits for it, 5 s at most, before it reports.
4. Report `{ watched, covered, deferred, transitions, pending, spends, webhooks }`: `watched` is the size
   of the watch list, `covered` the payments whose coins this run read, `deferred` those due for a look
   that it did not read (beyond the page, out of time, or unreadable). **A `deferred` that grows from run
   to run is a backlog.** `webhooks` counts the deliveries (attempted, delivered, retrying, failed,
   noEndpoint, held). `pending` lists the keyless spends due: `bounce` (unfunded coins
   other than the payment's), `claim` (the payment's coin unless disputed, and extra coins, past
   `claimAt`), `fallback` (the payment's coin when `disputed`, and other disputed coins, past `arbitrateBy`), `renew` (any of these coins within
   `renewalWindow` of its expiry). `spends` is what this run did with each claim, bounce and
   fallback (outcomes below). The route answers counts only:
   `{ watched, covered, deferred, transitions, pending, spends: { <outcome>: n }, webhooks }`.

### Which payments a run takes

`watchPage(now)` (`src/lib/backend/watch-list.ts`). Anybody can pile up checkouts, so no run depends
on reading the whole watch list, and no kind of payment, merchant or stuck payment can keep the
others out. The watch list: `awaiting_payment`, `paid`, `disputed`; `expired` payments with a contract
until their `arbitrateBy` (late payments), with a coin (an underpaid one: until it settles) or with a coin to
bounce (until it is gone); any
payment with `extraCoins` or [`disputedExtras`](#disputed-extras). Its kinds, in order:

| Kind      | Payments                                                                                                                                                                      | Places in turn |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `due`     | with a coin, and past `claimAt` (with a coin that can be claimed) or `arbitrateBy` (with a disputed one), or with a coin in its renewal window (`coin_due_at`), or never read | 75             |
| `money`   | any other with a coin (`paid`, `disputed`, underpaid, extra coins, disputed or not)                                                                                           | 50             |
| `waiting` | `awaiting_payment` without a coin; an expired one with a coin to bounce                                                                                                       | 100            |
| `tail`    | expired without a coin, only when due: on every tick for 2 h after the deadline, then every 6 h (`TAIL_INTERVAL_MS`), and once more in the hour before `arbitrateBy`          | 100            |

- **Places.** The page takes 75 `due`, 50 `money`, 100 `waiting`, 100 `tail`, then 75 `due` again, and
  so on. A kind with fewer payments leaves its places to the others. A run cut short by time has
  served every kind in proportion.
- **Within a kind** a payment's place is the better of two orders: the longest wait for the tick
  (`watched_at`, or the pay deadline when never taken), which guarantees every payment its turn; and the
  same with merchants taking one place each in turn, so one merchant's backlog does not hold back the
  others.
- **Bounds.** With `n` payments of a kind due and `p` places for it in a page, each is **taken** within
  about `2n / p` runs, whatever arrives meanwhile. That holds for runs that get through their page (a slow
  indexer or database makes `p` what a run has time for), for payments of the chunks (those hard to read
  wait for their own queue, below), and counts being taken, not being read: a payment whose read fails
  waits for another turn. A full page has at least about 450 `due`, 300 `money`, 600
  `waiting` and 600 `tail` places; a kind alone has all 2,000. At four runs an hour, 10,000 expired
  checkouts and nothing else are read once in 75 minutes. A small gateway reads all its money every run.
- **`watched_at` is the tick's alone**, written as a chunk starts, read or not: a payment that fails, or
  kills the run, goes to the back; and nobody can push a payment back through the public sync or the
  renewal job. (One migration set it, [data.md](data.md#migrations).) `last_synced_at` is any sync that did read the coins.
- **A late coin is still found.** The open pay page calls the public sync, so its buyer does not wait. A
  coin sent with the page closed is found by the `tail` looks: at the next tick in the first 2 h, within
  6 h (plus any backlog) afterwards. A coin needs 12 h of life to count as `paid`, so it is found in time
  to be renewed even if one look fails.
- **Alert.** Every run of either job logs `payments with money not read for over 120 minutes` with their
  number and the age of the oldest (`STALE_MONEY_MS`, eight ticks): the watcher is falling behind, or
  cannot read those payments.

These columns are written with raw SQL: they never move `updated_at`, which the admin's dispute list
shows as the date of the dispute. `coin_due_at` is written by every sync, by compare-and-set on the
status, coin and extra coins it judged: the earliest time one of the payment's coins to renew enters
its window, or, on a payment with no coin of its own, when a coin to bounce was seen.

### Crowded addresses

Anybody can send coins to a payment's address. An unfunded one is bounced back, so a payer can send the
same sats again and again: the address's **history** grows for free, until reading it whole takes
minutes. `readCoins` (`src/lib/backend/read-coins.ts`) reads in pages of 500 it asks for itself, with a
check for time between them (left alone, the SDK pages on for up to 1,000 requests after its caller gave up):

1. The payments of a chunk share a call: at most 4 pages and 5 s.
2. If that is not enough, each is read on its own, four at a time: again 4 pages and 4 s. If none of the first
   four answers, the indexer is what failed and the rest is left.
3. If an address is longer than that, its **unspent** coins (`spendableOnly`, at most 10 pages: each such
   coin holds somebody's sats) and the payment's **known** coins by outpoint (its own, the extra ones) in
   4 s more. The walk goes on from there as usual, looking up by outpoint a coin it does not see: renewals,
   disputes, claims and bounces (20 listed per run) work. What is lost is history nobody recorded: a coin
   that arrived and was spent between two looks, and the arrival date of a coin already renewed.
4. If not even those can all be read, the payment is synced as far as what was read goes, its known extra
   coins are kept, and it does **not** count as read (`last_synced_at`).

A payment not read whole (or not at all) is **troubled**: `read_failures` counts such ticks in a row, and a
read that is whole starts over. From the first one it shares no call: troubled payments go one by one, in
the page's order, through one worker of their own, joined by a second when the chunks are done. After 8
(`UNREADABLE_AFTER`, about two hours) the payment is flagged `unreadable`. A tick in which nothing answered
counts against nobody.

**Money that could not be read is still moved.** For the `due` payments not read or not reached, both jobs
use the coins the database knows of (`storedSpends`): the tick lists their `claim` or `fallback`, the renewal
job their `renew`. The spend jobs read each coin again by its outpoint before spending it.

**What is left.** An address with more than 5,000 **unspent** coins (over 1.6 million sats of the attacker's,
locked while they sit there) hides new coins: a renewal's successor may not be found, and then the
coin is renewed no further. The flag and the stale-money alert are what tells a person.

### Keyless spends (`src/lib/backend/mutations-spends.ts`)

`submitPendingSpends(pending, { deadline, ports? })` (the tick) and `renewPending(pending,
{ deadline, ports? })` (the renewal job) build each pending spend from the payment's **stored**
contract (`contractParams`, the open script from `contractAddress`, `disputeScript`, the stored
artifacts) with `buildSpend` ([contract.md](contract.md#spend-builders)) and submit it with no key
(`submitUnsigned`): the operator runs the script and cosigns, so the script, not the gateway,
decides who is paid (as far as the operator enforces it, [contract.md](contract.md#what-the-contract-cannot-enforce)). The public `/sync` lists spends but never submits them. A `claim` can also be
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
  operator's reason (so a change in its wording shows up). Nothing retries within a run. A coin the
  operator says is registered in a renewal is `busy` (`CoinBusyError`), not a duplicate, for renewals too: it is
  neither spent nor renewed. It counts as a failure and is retried.
- **Isolated.** Every spend runs in its own `try`: an operator or network error is logged and
  reported as `failed` (a later run lists it again), the others go on. Neither job throws because
  of a spend.
- **Tick: cap.** One by one, until `MAX_TX_SPENDS_PER_RUN` (8) were **submitted** (an attempt that
  submits nothing does not count), none started past `SPEND_BUDGET_MS` (45 s from the start of the
  run; the tick's `maxDuration` is 60 s) nor given more than `SPEND_TIMEOUT_MS` (15 s); the rest is
  `deferred`. `renew` entries are ignored.
- **Tick: fair order.** Spends that cannot succeed must not hold back the others, so the tick takes
  them from three queues, two, one and one at a time: settlements (`fallback`, then `claim`) never
  attempted, by turns between merchants (each merchant's longest due first); settlements attempted before, least recent first; bounces,
  a new one and a retried one in turn. The last attempt of each spend is a `SpendAttempt` row, written before the
  attempt (so a run that dies in one also loses its turn) and pruned after 30 days.
- **Failing spends.** The same row counts the failures in a row: the coin cannot be spent any more
  (`skipped`), a renewal holds it (`busy`: never a sign of an outage) or the operator refused the spend (`failed`); `submitted` and `duplicate` reset it. From
  `FAILING_AFTER` (8, about two hours of ticks) the payment is flagged **`spend_failing`**; the spend
  keeps its turn among the retries. An outage counts against no spend: an unreachable operator (5xx,
  429, network), indexer or database never does, nor does a run in which the operator refused
  three payments or more and accepted none. Flags are never removed, so the pages show
  `spend_failing` and `unreadable` on a settled payment only while they find another coin of it: the merchant's payment
  page an extra coin, disputed or not (`flagText`), the arbiter's one still in dispute. The merchant's list knows only
  `extraCoins`, so it does not show them for a disputed one.
- **Renewal fee (R-P2-7).** Renewals happen only inside `renewalWindow` (default 24 h), where
  mutinynet charges no intent fee. The pinned SDK (0.5.20) refuses any renewal the operator
  charges for; the renewal is then not made: outcome `renew_fee`, flag `renew_fee` on the payment
  and a warning in the log. The coin still has to be renewed before it expires (by hand, or once
  the SDK pays fees within `maxRenewFee`); `renew_overdue` follows if it is not.

| Outcome     | Meaning                                                                                  |
| ----------- | ---------------------------------------------------------------------------------------- |
| `submitted` | accepted by the operator (`txid`: the Arkade transaction, or the renewal's commitment)   |
| `duplicate` | the coin was already spent or gone, or the same transaction was already submitted        |
| `skipped`   | swept, past its expiry, or (renewal) held for the tick's spend, or its window not open   |
| `refused`   | the contract or a rule above forbids it: never submitted (flag `unspendable` if builder) |
| `renew_fee` | the operator charges for the renewal: not renewed, flag `renew_fee`                      |
| `busy`      | registered in a renewal that has not finished: neither spent nor renewed, retried        |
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

1. The tick's sync (`syncWithin`, within 60 s) over the payments of `renewalPage(now)`. **First every
   payment with a coin in its renewal window, wherever the tick's queue is and however recently the tick
   read it**: by `coin_due_at` (extra coins included), or by the expiry of its own coin; at most
   `RENEWAL_PAGE` (5,000, far more than a run can renew): coins under 12 h from expiry first, and within each
   half merchants in turn, four coins at a time, nearest expiry first, so that no number of coins of other
   merchants keeps one out. Then at most 1,000 payments with money that no sync has read for 2 h, so a tick
   that is stopped or behind hides no coin (the troubled ones last and in a random order: they cannot hold
   the places). The job does not write `watched_at`: the two jobs never skip a payment because of each other.
   A payment in its window that **could not be read** is still renewed (`storedSpends`,
   [above](#crowded-addresses)). Transitions are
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
3. Sync the payments whose renewal was submitted once more (12 s at most): it records where their coins went
   (the watcher's own compare-and-set), so the next renewal, the tick's spends and **Claim now** / **Renew
   now** in the browsers use the new coin and not the spent one. A coin not indexed yet is left to the next sync.
4. Report `{ watched, covered, deferred, transitions, pending, renewals }` (`deferred`: payments of step 1
   not read); the route answers `{ watched, covered, deferred, transitions, renewals: { <outcome>: n } }`.

Two overlapping runs (a slow run past the next 15-minute mark) may register the same coin twice:
the second is refused by the operator (`busy`), never spent twice. A `busy` renewal is not a success: it goes to the
retries, and `renew_overdue` rises from the sync if the coin is not renewed in time.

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
header). **The indexer is read at most once every 3 s per payment** (`PUBLIC_SYNC_INTERVAL_MS`), whoever
asks and on every server instance (`claimPublicSync`, a compare-and-set on `sync_claimed_at`), every 30 s after a
read that failed, every 60 s for a troubled payment; not at all
within 3 s of any other sync that read the payment nor for one that cannot move (`created`, settled), and for at
most 10 s; otherwise the answer is the stored status. The pay page asks every 10 s, so its own calls are never
held back. `read` says whether the coins were read for this answer; when they were not and the payment can still
move, `retryAfterMs` says when to ask again: a page that asks once after an action must do so, or it shows the
old status until the next poll. Answers `{ id, status, read, retryAfterMs? }` and nothing else; 404 for an unknown id, 429 over the limit. A
transition it wins writes its webhook event like the tick's; the next tick delivers it.

After an action of its own (release, dispute, refund, verdict, a Lightning forward) a browser calls
`syncPaymentNow` (`src/lib/sync-payment.ts`, rule in `src/lib/sync-now.ts`): an answer with `read: false`
came from the stored status, so the sync is asked again after `retryAfterMs`, twice at most; a wait above
5 s is left to one background retry, and `read: false` without a wait is not retried.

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
- **A second disputed coin is kept alive, not decided.** The jobs renew it and send it back after `arbitrateBy`
  ([above](#disputed-extras)), but the app offers `partialRefund` only for the payment's own coin, and the arbiter's list
  shows only payments in status `disputed` ([contract/dispute.md](contract/dispute.md#two-disputed-payments)).
  A settled payment whose second coin was disputed before this was built, and that neither carries `extra_coin` nor
  has a stored reason, was not found by the migration: until its coin expires, only the buyer's page and the merchant's reach it.
- **Merchants are cheap.** Taking turns by merchant does not stop somebody with many merchant accounts;
  the places per kind and the order by waiting time do, so such a flood slows the kind it is in (the
  `2n / p` bound) and no other.
- **An indexer call that times out goes on in the background.** The SDK's reads take no abort signal:
  the job stops waiting, but the SDK keeps that one page's request for up to 30 s an attempt, three attempts,
  in one of its six slots per operator. Six such calls at once hold back the instance's other reads.
- **An unrolled coin never settles the payment.** Its status stays `paid` or `disputed` with the flag
  `unrolled` and no webhook is sent (the status does not change), also after the merchant and the buyer moved the coin on-chain: the watcher does not follow it there.
- **`ambiguous_renewal` stops the walk.** When renewals cannot be paired with their old coins, the
  watcher stays at the old `coinOutpoint` (already spent) and moves nothing for that payment until
  the ambiguity is resolved.

## Resource → endpoint → backend

| Resource         | Endpoint                                  | Backend                                                                                                                                                             |
| ---------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tick             | `GET /api/internal/tick` (`CRON_SECRET`)  | `runTick` (`src/lib/tick.ts`) → `watchPage`, `syncWithin`, `withStoredSpends`, `transition`, `deliverDue`, `submitPendingSpends`, `lateRatesDue`, `recordLateRates` |
| Renewal job      | `GET /api/internal/renew` (`CRON_SECRET`) | `runRenewals` (`src/lib/renew.ts`) → `renewalPage`, `syncWithin`, `withStoredSpends`, `renewPending`                                                                |
| Prune            | `GET /api/internal/prune` (`CRON_SECRET`) | `runPrune` (`src/lib/prune.ts`) → `mutations-prune.ts`                                                                                                              |
| Sync one payment | `GET`/`POST /api/pay/[id]/sync` (public)  | `syncPublicPayment` (`mutations-sync.ts`); lists spends, submits none                                                                                               |
| Keyless spends   | operator `submitTx`/`finalizeTx`, intents | `submitPendingSpends`, `renewPending` (`mutations-spends.ts`) → `buildSpend`, `submitUnsigned` (`spend.ts`)                                                         |
| Indexer          | operator `getVtxos`, `getVirtualTxs`      | `getIndexer()` (`src/lib/ark/indexer.ts`, 20 s timeout per read); a spend's coin by outpoint through the spend client                                               |

## Entities

`Payment` columns the watcher writes: `status`, `paidAt`, `paidAmount` (BigInt, the payment's
coin's value; a number in the API), `coinOutpoint`, `extraCoins` (JSON), `disputedExtras` (JSON, [above](#disputed-extras)), `vtxoExpiresAt`,
`lastRenewedAt`, `settledAt`, `verdict` (`arbitrate` | `fallback`), `refundedAmount` (BigInt, on `refunded`), `refundedItems` (JSON, with it), `txids` (JSON
array: the funding coin's txid, then each Arkade transaction that spent the payment's coin),
`flags` (column `flag`, above), and the jobs' bookkeeping `lastSyncedAt`, `watchedAt`, `syncClaimedAt`,
`coinDueAt`, `readFailures` ([above](#which-payments-a-run-takes)). It clears `buyerReleasePsbt` and `merchantRefundOffer` when the coin moves. It reads `contractAddress`, `contractParams`, `disputeScript`,
`contractLeaves`, `claimAt`, `arbitrateBy`. Each transition with an event type also writes a
`WebhookEvent` row (the outbox, [merchant/webhooks.md](merchant/webhooks.md#entities-and-mechanics)).

## Environment

`CRON_SECRET` (random, ≥ 16 characters; all three jobs). `SIGNED_ACTION_RETENTION_DAYS` (90). The indexer is the operator's
(`NEXT_PUBLIC_ARK_OPERATOR_URL`).
