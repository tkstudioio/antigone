# Lightning spike findings (2026-12-20)

Can the buyer's browser pay a payment with Lightning on mutinynet? The idea under test: run a
Lightning → Arkade swap into the buyer's **own** wallet (the key derived from the receipt code), then
send exactly the payment amount to the verified contract address, with no server of ours involved.
Result: **quotes, invoices and the paid path work** (2026-12-21: an external payer paid an invoice,
the claim delivered the exact amount and it was forwarded; [Paid run](#paid-run-2026-12-21)). **Still
untested:** the payer refund of an unclaimed swap past `refundLocktime`, the auto-claim of a client
resumed after a reload mid-swap, and sub-dust change. Nothing in the app was changed.

## Run it

`pnpm spike:lightning` (`scripts/spike-lightning.ts`; imports only `src/lib`). Steps: a reachability,
b wallet, c quote + receive per amount and the limits, d optional faucet payer, e claim and forward
send (only if a swap is paid), f reload simulation. Nothing is spent unless someone pays an invoice.

| Env                   | Default                             | Meaning                                                  |
| --------------------- | ----------------------------------- | -------------------------------------------------------- |
| `SPIKE_AMOUNTS`       | `330,1000,2000,10000`               | receive amounts quoted and swapped (sats)                |
| `SPIKE_LIMIT_AMOUNTS` | `100,329,5000001`                   | quote-only probes outside the registry limits            |
| `SPIKE_PAY_AMOUNT`    | `2000`                              | the swap whose invoice is printed and (optionally) paid  |
| `SPIKE_WAIT_SECONDS`  | `0`                                 | wait for an external payer on the printed invoice        |
| `FAUCET_TOKEN`        | unset                               | GitHub login bearer token for the faucet's Lightning API |
| `SPIKE_OUT`           | `<tmp>/spike-lightning-result.json` | result file                                              |

## Versions and stack

| Piece                   | Version                           | Note                                                                                                         |
| ----------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `@arkade-os/sdk`        | 0.5.20 (unchanged)                | `pnpm why @arkade-os/sdk` shows this one version only.                                                       |
| `@arkade-os/swap`       | **0.1.22** (exact, dev)           | Last release pinning the SDK exactly to 0.5.20 (0.1.23–0.1.26 pin 0.5.21–0.5.24). Solver network over Nostr. |
| `light-bolt11-decoder`  | 3.2.0 (dev)                       | Invoice decoding in the spike.                                                                               |
| `@arkade-os/boltz-swap` | 0.3.67 (2026-08-13), **not used** | Depends on `@arkade-os/sdk` 0.4.62, incompatible with the pinned 0.5.20.                                     |

pnpm printed `[WARN] Issues with peer dependencies found` on install (not investigated).

## Reachability (step a)

| Endpoint                                                                     | Result                                                                                     | Latency             |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------- |
| Operator `https://mutinynet.arkade.sh/v1/info`                               | 200; dust 330, exit delay 2048, signer key present                                         | 190–536 ms (4 runs) |
| Solver registry `https://arkade-os.github.io/solver-registry/mutinynet.json` | 200                                                                                        | 34–179 ms           |
| Nostr relay `wss://nostr.arkade.sh`                                          | connects                                                                                   | 146–169 ms          |
| Legacy Boltz `https://api.boltz.mutinynet.arkade.sh`                         | TLS handshake fails: `SSL alert number 40` (Node), `SEC_E_ILLEGAL_MESSAGE` (curl/schannel) | fails in 24–42 ms   |
| `https://boltz.mutinynet.arkade.sh`                                          | `404 page not found` on every path                                                         | —                   |
| `https://api.ark.boltz.exchange`                                             | `ENOTFOUND`                                                                                | —                   |
| Mainnet `https://api.boltz.exchange/v2/swap/reverse`                         | answers, lists only BTC and L-BTC pairs (no Arkade); mainnet, not used                     | —                   |

Discovery: market `BTC/lightning:BTC`, solver `ln-solver-mutinynet` (discovery pubkey `3f8315…e8d5`),
card `fee_bps` 30 + `fee_flat` 50, limits 330..5,000,000 sats, transport Nostr only. **No executor**
(offline claim service) is listed for mutinynet; every receive reports `offlineClaim: null`.

## Wallet (step b)

The wallet built from a fresh receipt code has an Arkade address **equal** to `walletAddressForKey`
(`equal: true`), i.e. the contract's refund address. The quote's `profile.payoutAddress` is that same
address, so the swap pays the buyer's own wallet.

## Quotes (step c)

Receive amount = what the wallet gets (the quote is **take-exact**: `take.amount` and
`profile.expectedAmount` equal the requested amount). Invoice = what the payer pays. Times are from
the 2026-12-20 verification run; the spread is over five runs (four on 2026-12-20, one on
2026-12-21, same invoices and fees).

| Receive (sats) | Invoice (sats) | Payer fee | Fee % | Card formula | Quote ms (range) | Receive ms (range) | Invoice expiry | Refund locktime |
| -------------- | -------------- | --------- | ----- | ------------ | ---------------- | ------------------ | -------------- | --------------- |
| 330            | 381            | 51        | 15.5  | 51           | 920 (850–1632)   | 916 (916–1783)     | 1,799 s        | 7,200 s         |
| 1,000          | 1,053          | 53        | 5.3   | 53           | 557 (557–854)    | 819 (819–1565)     | 1,799 s        | 7,199 s         |
| 2,000          | 2,056          | 56        | 2.8   | 56           | 549 (549–971)    | 900 (900–978)      | 1,800 s        | 7,200 s         |
| 10,000         | 10,076         | 76        | 0.76  | 80           | 608 (558–966)    | 906 (786–965)      | 1,799 s        | 7,199 s         |

- Fees are the solver's **quote**, not exactly the card formula (`fee_bps` 30 + `fee_flat` 50 would
  give 80 at 10,000, the quote is 76). The UI must show the quoted invoice amount and never compute it.
- `quote` is a price lookup; `receive` creates the swap (an `rfq` over Nostr, `accepted` then `open`
  about 0.3 s later) and returns the BOLT11 invoice. Invoice expiry about 30 min, refund locktime
  about 2 h after creation.
- `lockupAddress` is an Arkade address on the same operator; `contractVersion` `unified-htlc-v1`.

## Limits

Amounts 100, 329 and 5,000,001 all fail with the same error (no dedicated min/max message):

`UnsupportedRoute: unsupported route: no market serves lightning:btc -> arkade:btc on the active discovery snapshot`

The UI must check 330..5,000,000 itself. The lower bound never bites in practice: a payable amount is
already well above 330 (`amount − fee − 4 × maxRenewFee ≥ dust` with `fee ≥ dust`,
[merchant.md](merchant.md#public-api-create-and-read-payments)). Payments above 5,000,000 sats get no
Lightning option.

## Swap record and persistence

The record (~2.7 KB JSON, `kind: "lightning_receive"`, `family: "rfq"`, `state: "pending"`) holds the
BOLT11, `paymentHash`, `lockupAddress`, `lockupPkScript`, `refundLocktime` and a `profile` with
`signer.signingDescriptor` (`tr(<buyer x-only key>)`), `hashlock.preimageSaltHex` (random, 32 bytes),
`expectedAmount` and `payoutAddress`. **No raw preimage is stored** (`containsPreimageHex: false`).
Per the SDK types the preimage is re-derived from the wallet key plus the salt
(`preimageForSwapRecord`), so **the record (the salt) must be persisted**: the key alone is not enough.

## Reload simulation (step f)

| Case                                                | Result                                                      |
| --------------------------------------------------- | ----------------------------------------------------------- |
| Second client, same wallet and same repository      | lists 4 of 4 swaps, all `open`; `onUpdate` replays 8 events |
| Second client, records copied into a new repository | lists 4 of 4, all `open`                                    |
| Second client, same key, **empty** repository       | lists **0**: nothing is recovered from the key              |

So the pay page must persist the swap record next to the `pay:<id>` record (it holds the receipt code
already) or the swap cannot be resumed after a reload.

## Paid run (2026-12-21)

One 2,000-sat receive (swap `rfq:0bafb1a6…`), its 2,056-sat invoice paid by an external payer from
the Mutinynet faucet (step d skipped, no `FAUCET_TOKEN`). Times `t` are from the start of the run; the
script's client stayed online the whole time (no executor).

| Step                           | Result                                                                 | Time                |
| ------------------------------ | ---------------------------------------------------------------------- | ------------------- |
| Swap created                   | `accepted`, then `open`                                                | t = 9,290, 9,677 ms |
| Solver lockup seen             | `funded`, state `claimable`                                            | t = 97,668 ms       |
| Claim                          | `claimed`, state `settled`                                             | t = 109,010 ms      |
| Wallet after claim (`e_coins`) | one coin of **2,000** sats (`preconfirmed`, available 2,000): no fee   | —                   |
| Forward `wallet.send` of 2,000 | destination got one coin of 2,000, sender left at 0: no fee, no change | 13,627 ms           |
| Send leaving sub-dust change   | skipped ("nothing left to try with")                                   | —                   |

- Claimed coin: `4a5533789f66fcf029a40f326b215f7eb3735b16857a9c84b1179cd6d66609e4:0`.
- Forward send: `4bd9835dc9230687353a236a6ea42ac821f98a6268202b0aa99e4ecfe819c43b` (the 13,627 ms
  include a 3 s sleep in the script).
- **Payment → claim latency is not measured**: the payer was external, so the moment of payment is
  unknown (`payToFirstFundedMs` and `payToClaimedMs` are null). Only lockup seen → claimed is,
  about 11.3 s. The whole run, the human paying included, took about 124 s (`totalMs` 123,926;
  `waitedMs` 96,454).

## Verified vs untested

| Claim                                                                               | Status                           |
| ----------------------------------------------------------------------------------- | -------------------------------- |
| Operator, registry and Nostr relay reachable from Node                              | verified                         |
| `@arkade-os/swap` 0.1.22 runs on SDK 0.5.20 (one SDK version in the tree)           | verified                         |
| Buyer wallet address = `walletAddressForKey`; swap payout address is that address   | verified                         |
| Quote and invoice for 330, 1,000, 2,000, 10,000 sats; take-exact; fees as above     | verified                         |
| Out-of-limit amounts refused with `UnsupportedRoute`                                | verified                         |
| Record shape and size; resume from a copied record                                  | verified                         |
| An actual Lightning payment of the invoice                                          | verified (external payer)        |
| The solver's lockup and the claim, client online (lockup seen → claimed ~11.3 s)    | verified                         |
| Payment → claim latency                                                             | **untested** (external payer)    |
| Value of the claimed coin equals the amount exactly                                 | verified (2,000 sats)            |
| Forward `wallet.send` of the exact amount to a throwaway address: no fee, no change | verified                         |
| Sub-dust change behaviour of that send                                              | **untested**                     |
| The resumed client's auto-claim                                                     | **untested**                     |
| Behaviour at `refundLocktime` (unpaid or unclaimed swap)                            | **untested**                     |
| Legacy Boltz endpoints (`@arkade-os/boltz-swap` default)                            | **dead** from here (table above) |

The Mutinynet faucet `POST https://faucet.mutinynet.com/api/lightning {bolt11}` needs a GitHub login
bearer token or an L402 credential; neither was available, so step d was skipped (both days) and nothing was
bypassed. Unrelated: `pnpm tsc` shows pre-existing errors in `src/lib/backend/mutations-merchant.ts`,
`mutations-payments.ts`, `query-merchant.ts` and two db tests (`defaultLinkTtlMinutes`…), apparently a
stale generated Prisma client; none in the spike.

## Outbound spike (2026-12-23)

Can the refund wallet pay a Lightning invoice (Arkade → Lightning)? `pnpm spike:lightning:out`
(`scripts/spike-lightning-out.ts`): a fresh receiver wallet mints invoices with `receive`, a sender
wallet quotes and pays them with `quote({ to: bolt11 })` + `accept`. The sender's key and swap
records are kept in a state file (`SPIKE_STATE`, default `<tmp>/spike-lightning-out-state.json`) so
a funded sender and an unfinished swap survive between runs. Result: **the solver serves the route
and quotes it; no payment was made**, because no funded mutinynet wallet was available (there is no
`spike/.keys.json` here and the faucet needs a GitHub login). Two runs, same numbers.

| Env                  | Default           | Meaning                                                                 |
| -------------------- | ----------------- | ----------------------------------------------------------------------- |
| `SPIKE_AMOUNTS`      | `330,…,100000`    | what the receiver takes; its invoices are what the sender quotes        |
| `SPIKE_PAY_AMOUNT`   | `1000`            | the invoice a funded sender pays (step e)                               |
| `SPIKE_FAIL`         | unset             | `1`: also pay an invoice nobody can claim (step f, the refund path)     |
| `SPIKE_WAIT_SECONDS` | `180`             | how long steps e and f wait for a final outcome                         |
| `SPIKE_SENDER_KEY`   | random, then kept | the sender's private key (hex) for a new state file                     |
| `SPIKE_STATE`        | `<tmp>/…`         | sender key + swap records (the app's `LocalSwapRepository` over a file) |

Market: the same card, `ln-solver-mutinynet`, key `arkade:…/bolt11:…`, limits 330..5,000,000 on both
legs. Quotes (`give` = what leaves the wallet, `take` = the invoice):

| Invoice (sats) | Give    | Fee | Quote ms | Quote valid | Refund locktime |
| -------------- | ------- | --- | -------- | ----------- | --------------- |
| 381            | 433     | 52  | 568      | ~119 s      | ~12,598 s       |
| 1,053          | 1,107   | 54  | 527–567  | ~118 s      | ~12,598 s       |
| 2,056          | 2,113   | 57  | 531–534  | ~119 s      | ~12,598 s       |
| 10,076         | 10,157  | 81  | 757      | ~118 s      | ~12,597 s       |
| 100,301        | 100,653 | 352 | 867      | ~118 s      | ~12,597 s       |

- **Take-exact on the invoice**: `take` = the invoice amount, `give` = invoice + fee, the fee in
  Arkade BTC. All five fees equal `50 + ceil(give × 0.3 %)` (the card's `fee_flat` 50 + `fee_bps`
  30, on the give side; on the invoice side the last row would be 351).
- **Max sendable from a balance B**: `B − (50 + ceil(B × 0.3 %))` never costs more than B under
  that formula and leaves at most a sat or two; the app uses it only as a suggestion and takes the
  real quote before anything moves.
- The quote is valid about **2 minutes**; the refund locktime of a send is about **3.5 hours**
  (a receive: 2 hours).
- `quote({ to: bolt11 })` is enough (the give leg defaults to the wallet's BTC). An amount beside an
  invoice is `AmountMismatch`; a send without an invoice is refused ("a lightning send is quoted
  against the amountful invoice it pays"), so there is no give-exact quote: "send everything" must
  compute the invoice amount first.
- `accept` with an empty wallet throws `InsufficientFunds: funding needs 1107 … wallet holds 0`
  **before** anything is stored (0 swaps before and after). The same in the browser: the review
  dialog showed a real quote (4,061-sat invoice, fee 63) and **Send** on an empty wallet answered
  "The wallet no longer holds enough", with nothing in `localStorage`.
- Upper limit not probed: the receiver could not mint a 5,000,000-sat invoice (its own
  `amount_out_of_range`).

| Claim                                                                         | Status                           |
| ----------------------------------------------------------------------------- | -------------------------------- |
| The solver quotes Arkade → Lightning on mutinynet; fees and validity as above | verified                         |
| Fee formula, max sendable amount                                              | verified against five quotes     |
| Unfunded `accept` refuses before storing                                      | verified (script and browser)    |
| A real payment: funding, time to `paid`, the receiver's coin                  | **untested** (no funded wallet)  |
| What a send that cannot complete does, and the refund after the locktime      | **untested**                     |
| Whether the solver gives up early on an unroutable invoice                    | **untested**                     |
| Sub-dust change of the funding send (operator `vtxoMinAmount` is 1)           | **untested**                     |
| A Lightning address resolved from a browser (CORS)                            | **untested** (none on mutinynet) |

To finish it: send a few thousand sats to the sender address the script prints (`a_wallets`), then
run it again (step e pays `SPIKE_PAY_AMOUNT`'s invoice), and once more with `SPIKE_FAIL=1` (step f
pays an invoice whose receiver is gone; re-run after the refund locktime with the same
`SPIKE_STATE` to watch the resumed client take the sats back).

## Finish the spike

What remains:

- **Refund:** leave a paid but unclaimed swap past `refundLocktime` (~2 h) and confirm that the payer
  is refunded.
- **Resumed auto-claim:** pay an invoice with the client stopped, then resume it from the persisted
  record.
- **Sub-dust change:** forward less than the claimed coin, leaving change below dust.

To pay an invoice, run with `SPIKE_WAIT_SECONDS=120` and pay it from a mutinynet Lightning wallet or
the faucet, or set `FAUCET_TOKEN`.

## Open questions

- Payment → claim latency (only lockup seen → claimed is measured, ~11.3 s). No executor, so the
  buyer's browser must claim: what happens to a swap whose tab stays closed until it reopens?
- What the SDK does at `refundLocktime` for an unclaimed swap, and who must act.
- Whether a send that leaves change below dust works and how the change is handled (an exact-amount
  send leaves none).
- Fee display: the invoice amount varies per quote and expires in about 30 min; the pay window is 10
  min ([checkout.md](checkout.md)). The contract accepts a late coin, so the invoice may outlive the
  window ([lightning-design.md](lightning-design.md)); the buyer pays the solver's fee on top of the
  payment amount.
- Solver trust and availability: one solver (`ln-solver-mutinynet`), one relay; neither is ours.
