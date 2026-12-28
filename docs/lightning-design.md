# Paying with Lightning (design, not built)

Status: **phases 1 and 2 built**, plus the reverse direction, **Send to Lightning** from the refund
wallet (what exists: [checkout/lightning.md](checkout/lightning.md)). Measurements and what is verified:
[lightning-spike-findings.md](lightning-spike-findings.md) (`pnpm spike:lightning`). Each statement
below is marked **(verified)** when the spike measured it, otherwise it is a design decision or an
**assumption** to retire in phase 0.

## Goal and the rule

A buyer on `/pay/<id>` can pay with any Lightning wallet instead of an Arkade wallet. The gateway
**never** receives Lightning, never sees an invoice, a preimage, a swap or a key, and never holds
funds. Everything happens in the buyer's browser, like the refund wallet ([wallet.md](wallet.md)).
The contract, the watcher, release, dispute and claim are unchanged: the contract only ever sees an
ordinary coin of exactly `amount` arriving at its address.

## Chosen flow

```mermaid
sequenceDiagram
  participant B as Buyer browser (receipt key)
  participant S as LN solver (Nostr)
  participant W as Buyer LN wallet
  participant O as Arkade operator
  participant G as Gateway
  B->>B: contract verified (verifyPaymentContract)
  B->>S: receive(amount, via lightning) -- quote, then accept
  S-->>B: hold invoice (amount + fee), HTLC terms
  B->>B: persist swap record (ln:<id>)
  B->>W: show invoice QR
  W->>S: pays invoice (held, not settled)
  S->>O: locks HTLC coin (amount) claimable by the buyer key
  B->>O: claim with preimage -> coin of amount in buyer wallet
  S->>S: learns preimage, settles the invoice
  B->>O: wallet.send(verified contract address, amount)
  B->>G: POST /api/pay/<id>/sync (as today)
  G->>O: watcher sees the coin: paid
```

1. **After verification only.** The `pay` stage gets two tabs: "Arkade" (today's QR) and
   "Lightning". The Lightning tab creates nothing until the buyer clicks **Get Lightning invoice**.
2. **The wallet is the receipt key's wallet**: the same SDK `Wallet` the refund wallet card builds
   from the receipt code (in memory, except the swaps' covenants). Its address is the contract's refund address
   **(verified: `walletAddressForKey` = wallet address = the swap's `payoutAddress`)**. So whatever
   the swap delivers lands in the refund wallet, recoverable on any device with the receipt code.
3. **Swap.** `@arkade-os/swap` `createSwapClient({ wallet, repository })` then
   `client.quote({ via: "lightning", amount, amountOn: "take" })` to show the fee, then
   `client.receive({ via: "lightning", amount, maxFee })`. `amount` is what the wallet receives
   (take-exact, **verified**); the invoice asks the payer for `amount + fee`.
4. **Invoice.** QR of `lightning:<bolt11>`, the invoice amount, "Lightning fee N sats", the invoice
   expiry (the solver's, about 30 min, **verified**).
5. **Claim.** The swap client claims automatically when the solver locks the HTLC (`onUpdate`
   outcome). The page must stay open (or be reopened) until then: no executor is used (below).
6. **Forward.** On `claimed`, the browser re-reads the view, checks the guards (below) and sends
   exactly `amount` to the **verified** contract address (`verified.address`, derived in this
   browser, never the server's string), with `sendFromWallet`, then `POST /sync`. The watcher sees
   an ordinary coin and moves the payment to `paid`. The forward txid is stored in the record.

### Why not Boltz (deviation from the starting brief)

The brief assumed a Boltz reverse swap. Its client `@arkade-os/boltz-swap` (latest 0.3.67,
2026-08) depends on `@arkade-os/sdk` 0.4.62, incompatible with our pinned 0.5.20 (two SDKs, no
Arkade Script covenants), and its mutinynet API `api.boltz.mutinynet.arkade.sh` fails the TLS
handshake **(verified)**. The current Arkade Lightning path is `@arkade-os/swap`, a solver network
discovered through a public registry and reached over Nostr, with the same reverse-swap shape
(hold invoice, HTLC on Arkade, claim with a preimage). **Version 0.1.22 is the one that pins
`@arkade-os/sdk` 0.5.20 exactly (verified: one SDK in the tree).** Consequence: upgrading the SDK
and this package must happen together.

### Configuration comes from the bundle, not from the gateway

The solver registry is the package's default `REGISTRY_URL[network]`
(`https://arkade-os.github.io/solver-registry/mutinynet.json`), optionally overridden by
`NEXT_PUBLIC_LN_REGISTRY_URL`; the feature is off unless `NEXT_PUBLIC_LIGHTNING_ENABLED=true`. Both
are inlined at build time, never read from a gateway API response. (The bundle itself is served by
the gateway, as is all the verification code; a gateway serving modified JavaScript is outside what
any in-page check can catch.) The swap client takes no operator URL: it reads the operator through
the wallet, which uses `NEXT_PUBLIC_ARK_OPERATOR_URL` like the rest of the page.

## Trust analysis

| Party                    | Can                                                                                                                                        | Cannot                                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Gateway                  | refuse service as today; lie about status (the browser rechecks the coin on the indexer before forwarding)                                 | see the invoice, swap, preimage or wallet; redirect the forward (the address is derived in the browser from verified parameters)          |
| Solver                   | refuse a quote; quote a high fee (shown before the invoice, capped by `maxFee`); never lock after being paid (the held payment fails back) | take the buyer's money: it is paid only when the buyer's claim reveals the preimage, which only the buyer's key and salt can derive       |
| Solver + operator        | collude around the claim (the operator sees the preimage in the claim it co-signs and could stall it until the solver's refund locktime)   | (the operator is already trusted for liveness in every Arkade spend; this adds nothing new for funds that never left a hold invoice)      |
| Nostr relay              | drop or delay messages (no swap)                                                                                                           | read or forge quotes beyond what the solver's signed card allows (**assumption**: the client verifies signed cards, per the package docs) |
| Buyer's Lightning wallet | pay or not                                                                                                                                 | —                                                                                                                                         |

Privacy: the solver learns the amount, the buyer's wallet key and its Arkade address, and that address
then pays the contract; it does not learn the merchant. The merchant learns nothing new.

Executor (offline claim service): **not used**. It would let a swap complete with the tab closed, but
it can open the preimage, and none is listed for mutinynet **(verified)**. Revisit in phase 3.

## Amount math

- The contract needs a coin of **at least `amount`**: a coin short of it is `underpaid`, which is
  **not paid** ([lifecycle.md](lifecycle.md#funding-paid-underpaid-extra-coins-bounce-candidates-ruling-r-p2-27)).
  The `4 × maxRenewFee` tolerance is reserved for renewals and is **never** used to absorb Lightning
  fees.
- So the swap is take-exact: `take = amount`. The payer pays `invoice = amount + fee`; the fee is the
  solver's **quote** (observed 51 / 53 / 56 / 76 sats for 330 / 1,000 / 2,000 / 10,000, roughly
  50 + ≤ 0.3 %, **verified**), never computed by the page.
- Fee ceiling passed as `maxFee`: `100 + ceil(amount × 1 %)` sats; above it the client refuses before
  anything exists (`MaxFeeExceeded`).
- Limits: the registry market is 330..5,000,000 sats **(verified)**; outside it the client throws
  `UnsupportedRoute`, so the page hides the Lightning tab for amounts above 5,000,000 (every payable
  amount is already above 330).
- Forward: `send(amount)` to the contract. The claimed coin is exactly `amount` and an Arkade send
  of the whole coin has no fee and leaves no change **(verified,**
  [paid run](lightning-spike-findings.md#paid-run-2026-12-21)**)**. If the claimed value is above
  `amount`, the change stays in the buyer's wallet (= refund wallet) when it is at least dust; below
  dust (**untested**) the page sends the whole coin (an overpayment the contract returns above 330
  sats on settlement, or the merchant keeps). If it is below `amount`, nothing is forwarded (the funds
  stay in the refund wallet, the page says so).

## Timing

| Clock                          | Value                                 | Consequence                                                                                                |
| ------------------------------ | ------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Pay window (`expiresAt`)       | 10 min from **Pay now**               | advisory, as today: the contract accepts a late coin                                                       |
| Invoice / quote expiry         | ~30 min **(verified)**                | the invoice can outlive the pay window                                                                     |
| HTLC `refundLocktime`          | ~2 h after the receive **(verified)** | the claim must happen before it, or the solver reclaims the lockup and the payer's held payment fails back |
| Watching of an expired payment | until `arbitrateBy` (days)            | a late forwarded coin is still seen and the payment moves `expired → paid`                                 |

Rules: the Lightning tab is offered only while at least 2 minutes of the pay window remain (a fresh
invoice right before expiry invites a late payment and a `payment.expired` webhook followed by
`payment.paid`, which merchants already must handle for late coins). A swap already created keeps
being driven after the window ends (stage below). The forward is refused once `claimAt` is less than
one hour away or the view's status is anything but `awaiting_payment` / `expired` with a contract.

## Persistence and reload

The swap record (~2.7 KB JSON, **verified**) holds a random `preimageSaltHex`; the preimage is
derived from the wallet key **and** that salt, so the receipt code alone cannot resume a swap: a
fresh repository on the same key finds 0 swaps, a copied record resumes **(verified)**. Decision:
a small `AssetSwapRepository` over `localStorage` key `ln:<paymentId>` = `{ records: [...],
forward?: { txid, at } }`, next to `pay:<id>` (same storage, same caveats, [checkout.md](checkout.md#known-limits)).
`receive` persists before it returns the invoice (package contract), so an invoice is never shown
that this browser could not claim. A reload rebuilds the client from that record **and the swap's covenant**, which the package
writes only to the wallet's contract store: it is kept under `ln:<paymentId>:contracts`
([storage](checkout/lightning.md#storage-and-reload)). Rejected: IndexedDB for the page's wallet, which would also store
its coins and history and could be lost apart from the records.

## Failure and recovery

| Case                                                       | What happens                                                                                                      | Page shows                                                                                                                   |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Invoice not paid, expires                                  | nothing locked                                                                                                    | the [warning](checkout/lightning.md#maybe-paid) until the refund time, **I didn't pay it: new invoice** if the window allows |
| Paid, solver never locks                                   | the held payment fails back to the payer at its timeout (**assumption**: hold invoice)                            | "Waiting for the Lightning payment to settle…", then "not completed, your wallet refunds"                                    |
| Paid, locked, tab closed, reopened before `refundLocktime` | the client resumes from `ln:<id>` and claims                                                                      | "Payment received, completing…"                                                                                              |
| Paid, locked, never reopened in this browser before 2 h    | solver reclaims the lockup; the invoice was never settled, so the payer is refunded (**assumption**)              | (another device cannot help: the salt is only here)                                                                          |
| Claimed, forward not done (closed tab, error)              | the coin sits in the buyer's wallet = refund wallet                                                               | **Complete payment** (this or any device with the receipt code), or Send to my wallet                                        |
| Forward done, sync slow                                    | the watcher picks it up at the next poll/tick                                                                     | "Payment sent, confirming…" until `paid`                                                                                     |
| Buyer also paid with the Arkade QR                         | an extra coin, as today                                                                                           | the existing "You paid more than once" card                                                                                  |
| Forward twice (two tabs)                                   | guarded: before sending, read the open script's coins from the indexer; a funded coin already there means no send | —                                                                                                                            |

**Complete payment** (refund wallet card, receipt-code unlock): shown when the payment is unpaid, the
contract is verified, the wallet holds at least `amount` and the forward guards pass. It is the
same forward, so it also works on another device.

## UI states

`payPageStage` (`src/lib/pay-page-stage.ts`) gains one input, `lightning: "none" | "active" |
"funds-waiting"`, and one stage:

- `pay` is unchanged; the Lightning tab inside it runs its own pure machine
  (`src/lib/lightning/stage.ts`, phase 1): `idle → quoting → quoted(fee) → creating →
invoice(bolt11, expiresAt) → settling (paid, waiting for the lock/claim) → claimed → forwarding →
forwarded(txid)`, plus `invoice-expired`, `refused(reason)`, `failed(error)`.
- New `lightning-late`: instead of `expired` when `lightning` is `active` (a swap past `invoice`
  and not terminal) or `funds-waiting`: shows only the Lightning panel, no Arkade QR.
- Once the coin exists the stage is `manage` as today; the record is then cleared of everything but
  the forward txid.

## Deviations in the build

- Swap records are not cleared after payment: an older unpaid invoice must stay claimable.
- The automatic forward waits until the wallet balance shows the coin.
- The forward runs under a Web Lock.
- Creating an invoice quotes first.
- The Lightning tab is forced while a swap settles (and while its sats wait in the wallet).
- `invoice-expired` is activity `none`, but `active` until its refund time ([warning](checkout/lightning.md#maybe-paid)); `forwarded` is `active`.

## Phased plan

| Phase              | Work                                                                                                                                                                                                                                                                                                        | Estimate |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 0 Finish the spike | done: invoice paid, lockup → claim (~11.3 s), claimed value exact, forward send of the exact amount. Left: sub-dust change, resumed auto-claim, one paid-but-unclaimed swap past `refundLocktime` to confirm the payer is refunded (hold invoice)                                                           | 0.5 day  |
| 1 Library          | move `@arkade-os/swap` to `dependencies`; `src/lib/lightning/` (localStorage repository, stage machine, fee ceiling, forward guards), `useLightningPayment` sharing the refund wallet's `Wallet`; lazy-load the package (Nostr) only on the Lightning tab; unit tests                                       | 2–3 days |
| 2 Pay page         | tabs, invoice card, progress states, `lightning-late`, **Complete payment** on the refund wallet card; update [checkout.md](checkout.md), [wallet.md](wallet.md), [glossary.md](glossary.md), the integration docs (`content/docs/`, buyer-borne fee); optional `pnpm e2e:lightning` with an external payer | 2–3 days |
| 3 Production       | mainnet registry behind config, solver policy (priority, health), revisit the executor and fee ceiling                                                                                                                                                                                                      | later    |

## Assumptions (to confirm)

1. The invoice is a hold invoice: an unclaimed swap refunds the payer (phase 0: needs the ~2 h test).
2. Confirmed: the claimed coin equals `take` and an Arkade send of it costs nothing (2,000 sats,
   [paid run of 2026-12-21](lightning-spike-findings.md#paid-run-2026-12-21)).
3. The client verifies the solver's signed quote (package documentation; not audited here).
4. One solver (`ln-solver-mutinynet`) and one relay are enough for mutinynet; availability is theirs,
   not ours, and the Arkade QR always remains.
5. The buyer pays the Lightning fee (shown before the invoice); merchants receive the full `amount`.
