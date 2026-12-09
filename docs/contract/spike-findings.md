# Arkade spike findings (Task 2.1, 2026-12-08)

The phase-0 spike retired risks R0–R4 of the design spec on mutinynet. Every function of the payment
contract was spent for real from Node, with the cases that must fail. The draft contracts it ran are
in [`spike/payment.ark`](spike/payment.ark) and [`spike/payment_dispute.ark`](spike/payment_dispute.ark)
(Task 2.2 starts from them). The spend fixtures under `src/lib/contract/__fixtures__/` were
regenerated in Task 2.7 from the Task 2.2 spends of the final contract (see Fixtures below).

## Versions

| Piece                 | Version                                 | Note                                                                                                                                                                                |
| --------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@arkade-os/sdk`      | **0.5.20** (pinned)                     | First release with ts-sdk#1266, #1271 and #1235 is **0.5.15**. 0.5.21 (2026-12-08) is refused by pnpm's `minimumReleaseAge` until a day after release.                              |
| `@arkade-os/compiler` | 0.1.1                                   | Through `compile` from `@arkade-os/sdk/compiler`; `pragma arkade ^0.1.0`. 0.2.0 exists and the SDK accepts it (`^0.1.0 \|\| ^0.2.0`): not adopted, an upgrade can change addresses. |
| Operator              | mutinynet `https://mutinynet.arkade.sh` | `GET /v1/info` below.                                                                                                                                                               |

## Mutinynet facts

- **The operator runs Arkade Script itself:** the emulator key the SDK uses for new contracts is the
  operator's `signerPubkey`, so every function with Arkade Script has cosign route `operator`; the
  separate emulator URL is not needed for our contracts.
- `unilateralExitDelay` 2048 s, `dust` 330, `maxOpReturnOutputs` 3.
- **Batch lifetime: 7 days** (a coin created 2026-12-08 22:35 expires 2026-12-15 22:35, renewed coins
  get a fresh 7 days).
- **Fees:** offchain Arkade transactions cost 0 (`txFeeRate` 0, `offchainOutput` 0: every spend
  below kept its value exactly). Intent (batch) fees: an offchain input pays **0.2 %** when its coin
  has more than 518,656 s (~6.0 days) left, **0 otherwise**; onchain inputs and outputs are free, so
  boarding cost nothing. A renewal in the last ~6 days of a coin's life is free.

## R0 — SDK support for compiler 0.1.x artifacts: retired

Both contracts compile with compiler 0.1.1 and load with `programFromArtifact(open, { contracts:
[dispute] })`; `client.contract(program, args)` gives a mutinynet address (`tark1…`). The child
artifact must be passed in `contracts` (otherwise: "PaymentOpen instantiates PaymentDispute; pass its
artifact in `contracts`").

## R1 — renewal without signatures: retired

`renew` (same function in both contracts):

```ark
@allow(unsigned-spend-path, "anyone may renew; the output keeps the script and the value up to the fee cap")
function renew() {
  require(checkTime(this.expiry - renewalWindow), "too early");
  require(tx.proof.field("type") == "register", "register only");
  require(tx.proof.field("onchain_output_indexes") == "[]", "offchain only");
  int renewed = this.activeInputIndex - 1;
  require(tx.outputs[renewed].value + maxRenewFee >= tx.input.current.value, "fee cap");
  require(this.tunnel(renewed, {script: true, value: false, assets: true}), "same script");
}
```

It is the pattern of the SDK's own `DelegatedVtxo` executor template. `tx.proof` exists only while
the operator checks a batch registration proof, so the function cannot be spent by an Arkade
transaction; `this.expiry` (`OP_PUSHEXPIRY`) is the coin's batch expiry; proof input k+1 maps to
proof output k, hence `activeInputIndex - 1`; `renewalWindow` and `maxRenewFee` are constructor
`int`s. Submitted with `arkade.renewProgramContractOutputs(client, [{ contract, coin }])`: an intent
the operator cosigns after running the script, **no owner key**, from a client with no identity.

| Run                                                         | Result                                                                                                                                          |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Renewal round 1                                             | commitment `810ed8b2…77c8`, 61 s, 20,000 → 19,960 sats (40 sats intent fee)                                                                     |
| Renewal round 2                                             | commitment `35086f2b…46a6`, 14 s, 19,960 → 19,920 sats; the new coin is a leaf of a confirmed commitment with a fresh 7-day expiry, same script |
| `renew` as an offchain transaction                          | rejected (`OP_VERIFY`: no proof message)                                                                                                        |
| Renewal with `maxRenewFee` 10 while the operator charges 40 | rejected (`fee cap`)                                                                                                                            |

**SDK gap.** `renewProgramContractOutputs` (0.5.20 and 0.5.21) refuses any renewal the operator
charges for ("the operator charges N sats, which a covenant renewal cannot pay"): it re-creates the
exact input value. Both rounds above ran with a spike-only patch (`pnpm patch`) that pays the fee out
of the renewed value. Without it, a renewal works only when the coin has under ~6 days left, which
is exactly the gateway's default window (24 h before expiry), so the stock SDK covers production
today. Consequences for the app:

- Keep `maxRenewFee` in the contract (round a percentage cap **up**, see the contract skill) so a
  change in the fee schedule does not strand coins; default 0.2 % of `amount`, rounded up.
- `renewalWindow` (gateway-wide, default 24 h) is also the anti-griefing bound: nobody can renew a
  coin before its last window, so nobody can burn the merchant's sats by renewing repeatedly.
- Track an upstream fix (fee-paying `renewProgramContractOutputs`); until then the tick renews only
  inside the free window and alerts if the operator ever charges there.
- Not observed live: a renewal with the **stock** SDK inside the free window (needs a coin at least
  ~1 day old). Re-run before Task 2.8 relies on it.

## R2 — covenant features: retired

Every function was spent on mutinynet (10,000-sat payments, fee 330 = max(dust, 1 %)):

| Function                                 | Who signed       | Outcome                               | Must-fail cases (all rejected)                                            |
| ---------------------------------------- | ---------------- | ------------------------------------- | ------------------------------------------------------------------------- |
| open `release`                           | merchant + buyer | `2a7c82df…`                           | merchant alone: `INVALID_SIGNATURE: missing 1 signatures`                 |
| open `claim`                             | nobody           | `7ef1ccb1…`                           | before T (`checkTime`); output 0 paying the buyer instead of the merchant |
| open `claim`, overpaid by 5,000          | nobody           | `8f83f472…` (surplus to the buyer)    | surplus sent anywhere but `buyerRefundScript`                             |
| open `refund`                            | merchant         | `922b3355…`                           | —                                                                         |
| open `bounce` (V = 5,000 < A)            | nobody           | `390e14fb…`                           | bounce of a fully funded coin                                             |
| open `dispute` → dispute contract        | buyer            | `29fe69a2…`                           | —                                                                         |
| dispute `arbitrate`, 6,000 / 3,670 / 330 | arbiter          | `ff1403bd…`                           | arbiter taking 1,000 more fee                                             |
| dispute `arbitrate`, merchant share 0    | arbiter          | `71f1045a…` (merchant output omitted) | —                                                                         |
| dispute `refund`                         | merchant         | `80745930…`                           | —                                                                         |
| dispute `fallback`                       | nobody           | `c7bc8368…`                           | before T2                                                                 |

What the spike settled:

- **Signatures** go in a tapscript with the function's name that replaces the synthesized leaf:
  `checkMultisig([merchantPk, buyerPk, tweak(operator, release)], [...])`. The Arkade Script half checks
  the outputs. `.send()` signs when the only non-operator key is the client identity (`refund`,
  `dispute`, `arbitrate`). With **two** user keys (`release`) `.send()` refuses; the flow is
  `build()` → each party signs input 0 of the Arkade transaction → `arkProvider.submitTx` → each
  party signs input 0 of every returned checkpoint → `finalizeTx`. Whether each party can sign its
  checkpoints _before_ submission (one round per browser instead of two) is untested: settle it in
  Task 2.10.
- **Child contract:** `new PaymentDispute(...)` with whole constructor parameters works; the address
  of the dispute contract is derived by the SDK from the child artifact.
- **Time:** `checkTime(t)` reads the operator's clock; "before T" is `!checkTime(claimAt)`.
- **An unused constructor parameter is not in the script**, so it does not change the address. The
  first draft left `paymentRef` unused (payments with equal parameters would share an address).
  It is now bound with `require(sha256(paymentRef) != paymentRef, "ref")` in `refund`; verified that a
  different `paymentRef` gives a different address.
- **Output counting:** every spend has the payouts, then an `OP_RETURN` extension output (the Arkade
  Script packet, `6a…`, value 0), then the P2A anchor (`51024e73`, value 0): `numOutputs` = payouts
  - 2. The contracts pin no `numOutputs`: on every path without a signature the minimum values of the
    pinned outputs add up to the input value, so no value is left for an extra output (a surplus at or
    below dust is the only unconstrained part, as in the compiler's escrow example).
- **Zero-value legs (`arbitrate`):** a share is either 0 (its output is omitted) or above dust,
  enforced in the script; layouts are `[merchant, buyer, fee]`, `[buyer, fee]`, `[merchant, fee]`.

## R3 — watching many contracts: retired

- `ContractManager` (owned by `Arkade.connect({ storage })`) in one Node process: registering 50
  contracts with `contract.on(...)` took 14.6 s (~0.3 s each, it fetches each script's history);
  `vtxo_received` arrived 4–5 s after `wallet.send()` started (the send itself takes ~4 s); RSS 152 MB.
- For a serverless tick, one `indexer.getVtxos({ scripts, spendableOnly: true })` call answered for
  50 scripts in 119 ms and 200 scripts in 130 ms. Deriving a script costs ~31 ms, so store each
  payment's `pkScript` at creation and never re-derive it in the tick.
- **Choice:** the tick polls the indexer in batches of ≤ 200 stored scripts; a long-running
  `ContractManager` is optional (lower latency), not required.

## R4 — who submits a no-signature spend: retired

`claim`, `bounce` and `fallback` were submitted by an `Arkade` client with **no identity** through
`contract.functions.<name>().from(coin).to(...).send()`; the operator runs the script and cosigns.
`renew` goes through `renewProgramContractOutputs` (R1). The gateway's cron needs no key.

## Fixtures (`src/lib/contract/__fixtures__/`)

Regenerated in Task 2.7 (`spike/task27/fixtures.ts`, gitignored) from the **Task 2.2** live spends
(task-2.2-report), replacing the spike-draft spends above; then, per Ruling R-P2-26, the Task 2.12
end-to-end run (`pnpm e2e:happy --write-fixtures`, [lifecycle.md](../lifecycle.md#end-to-end-check))
replaced `open.release`, `open.claim`, `open.refund`, `open.bounce` and `disputed.fallback` with
spends of the **final** contract made by the app itself, every parameter known, and added
`disputed.refund` and `open.dispute-fallback` (the dispute whose coin `disputed.fallback` spends;
`open.dispute` stays: `disputed.arbitrate` spends its coin). One JSON per spend: the Arkade
transaction (`txid`, `psbt` as the indexer returns it, decoded `outputs`), the contract coin it
spent (`coin`, as `getVtxos` reports it), the tap leaf the spend revealed (`leaf`, hex without the
version byte), and the payment parameters it was spent under (`params`, `unknownParams`,
`paramSources`, `operator`):

| Fixture                    | Ran on (contract commit)     | Leaf reproduced by the final artifact |
| -------------------------- | ---------------------------- | ------------------------------------- |
| `open.release`             | 9085d53, e2e `9c1fdb93…6ed7` | yes; whole coin script reproduced     |
| `open.claim`               | 9085d53, e2e `b91b7d93…037c` | yes; whole coin script reproduced     |
| `open.claim-short` (990)   | 6ffb51d                      | yes                                   |
| `open.claim-overpaid`      | a2da79e                      | no (settlement changed in 6ffb51d)    |
| `open.refund`              | 9085d53, e2e `4c969e48…897a` | yes; whole coin script reproduced     |
| `open.bounce` (400)        | 9085d53, e2e `6d1563a9…1d05` | yes; whole coin script reproduced     |
| `open.bounce-short` (987)  | 6ffb51d                      | yes                                   |
| `open.dispute`             | 9085d53 (final)              | no: `paymentRef` unknown              |
| `open.dispute-fallback`    | 9085d53, e2e `06b7a5e7…df92` | yes; whole coin script reproduced     |
| `disputed.arbitrate`       | 9085d53 (final)              | yes                                   |
| `disputed.arbitrate-split` | a2da79e                      | no (arbitrate changed in 9085d53)     |
| `disputed.fallback`        | 9085d53, e2e `557987a2…2c38` | yes; whole coin script reproduced     |
| `disputed.refund`          | 9085d53, e2e `43264c63…e522` | yes; whole coin script reproduced     |
| `open.renew`               | 9085d53 (final)              | n/a: a renewal reveals no leaf        |

Parameters come from `spike/task22.ts` (amounts, fee 330, renewal settings), `spike/.keys.json`
(keys and their default Arkade scripts) and the Arkade Script each spend executed (the emulator
packet: `claimAt`, `arbitrateBy`, `paymentRef`). `paymentRef` was random and appears only in
`refund`, so it is unknown (a zero placeholder) everywhere else; times a spend does not show are
placeholders too, all listed in `unknownParams`. Each leaf was checked by deriving the contract with
the recorded parameters. The Arkade transaction's input spends a checkpoint whose leaf is the
contract leaf itself; the coin's `spentBy` is that checkpoint and its `arkTxId` the transaction.
The e2e fixtures carry the payment's full frozen parameters (`unknownParams` empty) and the run
asserts that the final artifact reproduces both the revealed leaf and the coin's script.

A renewal has no Arkade transaction: `open.renew` holds the coin before and after one renewal (the
old coin is `settledBy` the commitment; the new coin keeps the script, 1,000 → 998 sats).

## Open items carried into Phase 2

1. Stock-SDK renewal inside the free window, observed live (before Task 2.8).
2. Fee-paying renewal upstream (`renewProgramContractOutputs`), or our own call, if the free window
   ever closes.
3. ~~One-round signing for the two-party `release` (Task 2.10).~~ **Settled (Task 2.10, live):
   yes.** The checkpoints `build()` returns have the same txids as the ones `submitTx` returns, so
   each party can sign the Arkade transaction and its checkpoints before submission. Two runs
   (`spike/task210.ts`, 700-sat payments, final contract): (a) both parties pre-signed, the merchant
   submitted **unsigned** checkpoints, then merged the pre-made signatures into the operator's
   returned checkpoints: `finalizeTx` accepted (`175be4c3…f4c9`); (b) the merchant submitted the
   **pre-signed** checkpoints: the operator returned them with all three signatures (it keeps the
   clients'), `finalizeTx` accepted (`98e4bd50…aba4`). Both parties' rebuilds of the release were
   identical (same ark txid and checkpoint txids). The app's flow (`presignRelease` /
   `cosignRelease`, [contract.md](../contract.md#spend-builders)) ran live as `4690fa64…8510`. So the
   buyer signs once (receipt page) and leaves; the merchant signs, submits and finalizes alone.
4. `paymentRef` binding: keep it in a leaf (the spike's `refund` check) when Task 2.2 rewrites the
   contract.
