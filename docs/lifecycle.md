# Payment lifecycle — statuses, the watcher and the tick

How a payment's status moves after the buyer registers (spec 7.4, 6.1). The server never signs
anything here: it **reads** the coins at the payment's two contract scripts from the Arkade
indexer and records what they show. Only values the indexer reported move a payment; the contract
stored at registration (params, scripts, leaves) says what they mean.

## Statuses and transitions

`ALLOWED` in `src/lib/payment-status.ts` (pure); every other pair is refused, staying put included.

| From               | To                 | What moves it                                                                                 |
| ------------------ | ------------------ | --------------------------------------------------------------------------------------------- |
| `created`          | `awaiting_payment` | the buyer registers (`registerBuyer`, [checkout.md](checkout.md#server-register-the-buyer))   |
| `created`          | `expired`          | the tick, past `expiresAt` (no buyer registered)                                              |
| `awaiting_payment` | `paid`             | a **funded** coin at the open script (below)                                                  |
| `awaiting_payment` | `expired`          | the tick, past `expiresAt`, no funded coin                                                    |
| `expired`          | `paid`             | a late funded coin (the contract ignores the checkout TTL; Review Focus 3)                    |
| `paid`             | `released`         | the coin spent by `release` (buyer + merchant) or `claim` (keyless, after `claimAt`)          |
| `paid`             | `refunded`         | the coin spent by `refund` (merchant)                                                         |
| `paid`             | `disputed`         | the coin spent by `dispute` (buyer): the payment now follows the disputed coin (output 0)     |
| `disputed`         | `resolved`         | the disputed coin spent by `arbitrate` (arbiter) or `fallback` (keyless, after `arbitrateBy`) |
| `disputed`         | `refunded`         | the disputed coin spent by `refund` (merchant)                                                |

`released`, `refunded` and `resolved` are terminal.

**Compare-and-set.** `transition(paymentId, from, to, patch)` (`src/lib/backend/mutations-sync.ts`)
is `updateMany where { id, status: from }` with the patch; it returns true only for the caller
that won. Two overlapping ticks, or a tick and a sync, never both apply a change (Review Focus 5):
the loser stops working on that payment. Side effects belong to the winner only: `syncPayment` and
`runTick` return the `Transition`s they won (`{ paymentId, from, to, at, txid?, spend? }`); Task 2.8
sends a webhook per transition from there. Non-status updates (expiry, renewal, flag) are
compare-and-set too, on `status` and `coinOutpoint`.

## Funded, paidAmount, bounce candidates (Review Focus 2, ruling R-P2-24)

Each coin at the open script is judged on its own, as the contract judges it: **funded** when
`amount − V ≤ RENEWALS × maxRenewFee` (`isFunded`, the `.ark`'s `funded`; `RENEWALS` = 4).

- The first funded coin (oldest `createdAt`) makes the payment `paid`: `paidAmount` = its value
  `V` (may be above `amount`, or short of it within the renewal budget, ≤ 0.8 %; the merchant sees
  it in the API and can refund), `paidAt` = the coin's `createdAt`, `coinOutpoint` = the coin,
  `vtxoExpiresAt` = its batch expiry, its txid appended to `txids`.
- An overpaid coin is paid (the contract returns the surplus above 330 sats to the buyer on
  settlement).
- A coin below the predicate (an underpayment, or each part of a split payment) leaves the status
  as it is and is listed as a `bounce` pending spend (Task 2.9 submits it: the contract refunds it to
  the buyer, and forbids bouncing a funded coin).
- Coins with a non-integer or non-positive value, or a malformed outpoint, are ignored.

## Following the coin

After `paid`, the watcher follows `coinOutpoint` (at most 8 steps per run):

- **unspent**: record `vtxoExpiresAt`; set `flag = "swept"` when the indexer reports it swept
  (the funds then need a batch swap to recover: the owner is alerted from the flag);
- **spent by an Arkade transaction** (`arkTxId`): fetch it (`getVirtualTxs`) and classify it with
  `classifySpend`, then transition (`settledAt = now` on a terminal status; `verdict` = `arbitrate`
  or `fallback` on `resolved`; `txids` gets the transaction). `dispute` moves `coinOutpoint` to the
  disputed coin (`<txid>:0`) and the loop continues there;
- **settled by a batch** (`settledBy`, a renewal): the new coin with the same script in that
  commitment, at most `maxRenewFee` smaller, becomes `coinOutpoint` (`vtxoExpiresAt`,
  `lastRenewedAt` updated; the status stays);
- anything else (unrolled, a spend that does not classify, a transaction the indexer does not
  return): logged, left for the next run.

### `classifySpend(contract, coin, spend)` (`src/lib/contract/classify.ts`)

`contract` is what the payment stored (`params`, `openScript`, `disputeScript`, `leaves`); `coin`
the indexer's view of the spent coin; `spend` either `{ kind: "arkade-tx", psbt }` or
`{ kind: "batch", successors }`. Returns `release | claim | refund | dispute | bounce | renew |
arbitrate | fallback`, or `unknown`.

- **Arkade transaction.** `release` and `claim` have identical outputs (so do `refund` and
  `bounce`): the **tap leaf** tells them apart. The transaction's input that spends the coin's
  checkpoint (`coin.spentBy`) reveals the leaf, which is the contract leaf itself; it must equal one
  of the payment's stored leaves of the coin's contract (open: `release`, `claim`, `refund`,
  `dispute`, `bounce`; disputed: `arbitrate`, `refund`, `fallback`). The outputs must then have
  that function's layout (payout scripts in order, then the `OP_RETURN` extension and the P2A
  anchor, [contracts/README.md](../contracts/README.md)); the transaction id must be the coin's
  `arkTxId`.
- **Batch.** `renew` is an intent, not an Arkade transaction: the coin is `settledBy` a commitment
  and a coin with the same script appears in it (`renewedCoin`).

Fixtures: the real spends in `src/lib/contract/__fixtures__/` (see
[contract/spike-findings.md](contract/spike-findings.md#fixtures-srclibcontract__fixtures__)).

## What is stored for watching (R3)

At registration `registerBuyer` stores, besides `contractAddress` and `contractParams`,
`disputeScript` and `contractLeaves` (JSON: function → leaf hex for both contracts, from
`deriveContract`). The watcher never derives: the open script is
`addressToScript(contractAddress)`. A row registered before these columns existed gets them derived
once, checked against its stored address, and saved.

## The tick

`runTick(now)` (`src/lib/tick.ts`), served by `GET /api/internal/tick`:

1. Sync the open payments: `awaiting_payment`, `paid`, `disputed`, and `expired` payments with a
   contract until their `arbitrateBy` (late payments). Their open and disputed scripts, deduplicated,
   go to the indexer in batches of **≤ 200 scripts per `getVtxos` call** (`SCRIPTS_PER_CALL`); a
   failed batch skips its payments until the next run; a payment that throws is logged and skipped.
2. Expire unpaid checkouts: `created`/`awaiting_payment` past `expiresAt` → `expired`, each by
   compare-and-set, **after** the sync so a payment that just arrived is paid, not expired.
3. Report `{ watched, transitions, pending }`. `pending` lists the keyless spends due, for Task 2.9:
   `bounce` (unfunded coins), `claim` (`paid`, past `claimAt`), `fallback` (`disputed`, past
   `arbitrateBy`), `renew` (the coin within `renewalWindow` of its expiry).

**Schedule.** `vercel.json` `schedules.payment-tick`: every 5 minutes, path target
`/api/internal/tick`, `requestMethod: "GET"` (Vercel Schedules; a path target rather than a private
function target so the route stays callable by hand and in tests). The route requires
`Authorization: Bearer ${CRON_SECRET}` (`cronSecret()` in `src/lib/config.ts`: unset or shorter than
16 characters refuses every call), compared in constant time, and answers with counts only.
Every 5 minutes needs a Pro plan (Hobby: at most every 15 minutes, 15-minute jitter). `maxDuration`
60 s.

## Sync one payment now

`GET` or `POST /api/pay/[id]/sync` (public, no input but the id; the proxy lets this `POST`
through unsigned): the same logic as the tick for one payment (`syncPublicPayment` →
`syncPayment`), rate-limited to 30 calls per minute per client IP (per payment without an IP
header). Answers `{ id, status }` and nothing else; 404 for an unknown id, 429 over the limit.

## Resource → endpoint → backend

| Resource         | Endpoint                                 | Backend                                                  |
| ---------------- | ---------------------------------------- | -------------------------------------------------------- |
| Tick             | `GET /api/internal/tick` (`CRON_SECRET`) | `runTick` (`src/lib/tick.ts`) → `syncRows`, `transition` |
| Sync one payment | `GET`/`POST /api/pay/[id]/sync` (public) | `syncPublicPayment` (`mutations-sync.ts`)                |
| Indexer          | operator `getVtxos`, `getVirtualTxs`     | `getIndexer()` (`src/lib/ark/indexer.ts`)                |

## Entities

`Payment` columns the watcher writes: `status`, `paidAt`, `paidAmount`, `coinOutpoint`,
`vtxoExpiresAt`, `lastRenewedAt`, `settledAt`, `verdict` (`arbitrate` | `fallback`), `txids` (JSON
array: the funding coin's txid, then each Arkade transaction that spent the payment's coin),
`flag` (`"swept"`). It reads `contractAddress`, `contractParams`, `disputeScript`,
`contractLeaves`, `claimAt`, `arbitrateBy`.

## Environment

`CRON_SECRET` (random, ≥ 16 characters). The indexer is the operator's
(`NEXT_PUBLIC_ARK_OPERATOR_URL`).
