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
