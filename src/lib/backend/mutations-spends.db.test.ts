import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PendingSpend } from "@/lib/backend/mutations-sync";
import { readContractArtifacts } from "@/lib/contract/artifacts";
import { deriveContract, type DerivedContract } from "@/lib/contract/derive";
import { OPERATOR, PAYMENT_PARAMS } from "@/lib/contract/fixtures";
import {
  RenewFeeError,
  type SpendCoin,
  type SubmitOutcome,
  type UnsignedSpend,
} from "@/lib/contract/spend";
import { testKey } from "@/test/sign-request";

type Db = typeof import("@/db").db;
let db: Db;
let spends: typeof import("@/lib/backend/mutations-spends");
let derived: DerivedContract;

beforeAll(async () => {
  ({ db } = await import("@/db"));
  spends = await import("@/lib/backend/mutations-spends");
  derived = await deriveContract(PAYMENT_PARAMS, OPERATOR);
});

let merchantPubkey: string;
beforeEach(async () => {
  await db.payment.deleteMany();
  coins.clear();
  submitted.length = 0;
  failWith.clear();
  merchantPubkey = await merchant();
});

async function merchant() {
  const { pubkey } = testKey();
  await db.account.create({ data: { pubkey, username: "merchant" } });
  const action = await db.signedAction.create({
    data: {
      pubkey,
      method: "PUT",
      path: "/api/merchant/settings",
      ts: BigInt(Date.now()),
      nonce: crypto.randomUUID(),
      bodySha256: "00",
      body: "{}",
      signature: "00",
    },
  });
  await db.merchant.create({
    data: { pubkey, displayName: "Shop", payoutAddress: "tark1x", settingsActionId: action.id },
  });
  return pubkey;
}

const MINUTE = 60_000;
let seq = 0;
const P = PAYMENT_PARAMS;

/** A payment of PAYMENT_PARAMS (amount 100,000, fee 1,000, maxRenewFee 200: band ≥ 99,200). */
async function payment(status: "paid" | "disputed" | "awaiting_payment", coinOutpoint?: string) {
  const id = `pay_${(++seq).toString(16).padStart(32, "0")}`;
  await db.payment.create({
    data: {
      id,
      merchantPubkey,
      nonce: "00".repeat(32),
      amount: P.amount,
      fee: P.fee,
      feeBps: 100,
      description: "Two coffees",
      successUrl: "https://shop.example/ok",
      cancelUrl: "https://shop.example/cancel",
      status,
      ...readContractArtifacts(),
      contractAddress: derived.address,
      contractParams: JSON.stringify(P),
      disputeScript: derived.disputeScript,
      contractLeaves: JSON.stringify(derived.leaves),
      claimAt: new Date(P.claimAt * 1000),
      arbitrateBy: new Date(P.arbitrateBy * 1000),
      expiresAt: new Date(Date.now() + 30 * MINUTE),
      coinOutpoint: coinOutpoint ?? null,
    },
  });
  return id;
}

// The two network boundaries (the indexer's view of one coin, the operator's submission) are
// injected: an in-memory chain and a recorder.
const coins = new Map<string, SpendCoin>();
const submitted: UnsignedSpend[] = [];
const failWith = new Map<string, unknown>();
let coinSeq = 0;

function coin(script: string, value: number, extra: Partial<SpendCoin> = {}) {
  const c: SpendCoin = {
    txid: (++coinSeq).toString(16).padStart(64, "0"),
    vout: 0,
    value,
    script,
    createdAt: new Date(Date.now() - MINUTE),
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * MINUTE),
    isSpent: false,
    isSwept: false,
    isUnrolled: false,
    ...extra,
  };
  coins.set(`${c.txid}:${c.vout}`, c);
  return `${c.txid}:${c.vout}`;
}

const ports: import("@/lib/backend/mutations-spends").SpendPorts = {
  async getCoin(outpoint) {
    return coins.get(outpoint) ?? null;
  },
  async submit(spend): Promise<SubmitOutcome> {
    const key = `${spend.fn}:${spend.vtxo.txid}:${spend.vtxo.vout}`;
    if (failWith.has(key)) throw failWith.get(key);
    submitted.push(spend);
    return { kind: "submitted", txid: `tx-${spend.fn}-${submitted.length}` };
  },
};

const run = (pending: PendingSpend[], deadline = Date.now() + 30_000) =>
  spends.submitPendingSpends(pending, { deadline, ports });

const outcomes = (report: Awaited<ReturnType<typeof run>>) =>
  report.results.map((r) => `${r.action}:${r.outcome}`);

describe("submitPendingSpends", () => {
  it("claims the payment's coin with the settlement outputs", async () => {
    const ref = coin(derived.script, P.amount);
    const id = await payment("paid", ref);
    const report = await run([{ paymentId: id, action: "claim", coin: ref }]);
    expect(outcomes(report)).toEqual(["claim:submitted"]);
    expect(report.results[0].txid).toBe("tx-claim-1");
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({ fn: "claim", at: "open" });
    expect(submitted[0].outputs).toEqual([
      { script: P.merchantScript, amount: P.amount - P.fee },
      { script: P.feeScript, amount: P.fee },
    ]);
  });

  it("bounces an unfunded coin whole to the buyer", async () => {
    const tracked = coin(derived.script, P.amount);
    const id = await payment("paid", tracked);
    const small = coin(derived.script, 500);
    const report = await run([{ paymentId: id, action: "bounce", coin: small }]);
    expect(outcomes(report)).toEqual(["bounce:submitted"]);
    expect(submitted[0].outputs).toEqual([{ script: P.buyerRefundScript, amount: 500 }]);
  });

  it("never bounces the payment's own coin, nor a funded coin", async () => {
    const tracked = coin(derived.script, 500);
    const id = await payment("awaiting_payment", tracked);
    const funded = coin(derived.script, P.amount - 4 * P.maxRenewFee);
    const report = await run([
      { paymentId: id, action: "bounce", coin: tracked },
      { paymentId: id, action: "bounce", coin: funded },
    ]);
    expect(outcomes(report)).toEqual(["bounce:refused", "bounce:refused"]);
    expect(submitted).toEqual([]);
  });

  it("falls back on the disputed coin: [buyer V − F, fee F]", async () => {
    const ref = coin(derived.disputeScript, P.amount);
    const id = await payment("disputed", ref);
    const report = await run([{ paymentId: id, action: "fallback", coin: ref }]);
    expect(outcomes(report)).toEqual(["fallback:submitted"]);
    expect(submitted[0]).toMatchObject({ fn: "fallback", at: "disputed" });
    expect(submitted[0].outputs).toEqual([
      { script: P.buyerRefundScript, amount: P.amount - P.fee },
      { script: P.feeScript, amount: P.fee },
    ]);
  });

  it("refuses a claim of a coin at the disputed script, and a coin at no script of the payment", async () => {
    const disputedCoin = coin(derived.disputeScript, P.amount);
    const stranger = coin("5120" + "77".repeat(32), P.amount);
    const id = await payment("paid", disputedCoin);
    const report = await run([
      { paymentId: id, action: "claim", coin: disputedCoin },
      { paymentId: id, action: "claim", coin: stranger },
    ]);
    expect(outcomes(report)).toEqual(["claim:refused", "claim:refused"]);
    expect(submitted).toEqual([]);
  });

  it("renews a coin at either script, one intent each", async () => {
    const open = coin(derived.script, P.amount);
    const disputed = coin(derived.disputeScript, P.amount);
    const id = await payment("paid", open);
    const report = await run([
      { paymentId: id, action: "renew", coin: open },
      { paymentId: id, action: "renew", coin: disputed },
    ]);
    expect(outcomes(report).sort()).toEqual(["renew:submitted", "renew:submitted"]);
    expect(submitted.map((s) => s.at).sort()).toEqual(["disputed", "open"]);
    for (const s of submitted)
      expect(s.outputs).toEqual([{ script: s.vtxo.script, amount: P.amount }]);
  });

  it("flags renew_fee and spends nothing when the operator charges for a renewal", async () => {
    const ref = coin(derived.script, P.amount);
    const id = await payment("paid", ref);
    failWith.set(`renew:${ref}`, new RenewFeeError(2));
    const report = await run([{ paymentId: id, action: "renew", coin: ref }]);
    expect(outcomes(report)).toEqual(["renew:renew_fee"]);
    expect(submitted).toEqual([]);
    const row = await db.payment.findUniqueOrThrow({ where: { id } });
    expect(row.flags).toBe("renew_fee");
  });

  it("treats a coin already spent or gone as a duplicate, without submitting", async () => {
    const spent = coin(derived.script, P.amount, { isSpent: true, spentBy: "ab".repeat(32) });
    const id = await payment("paid", spent);
    const gone = `${"cd".repeat(32)}:0`;
    const report = await run([
      { paymentId: id, action: "claim", coin: spent },
      { paymentId: id, action: "bounce", coin: gone },
    ]);
    expect(outcomes(report)).toEqual(["claim:duplicate", "bounce:duplicate"]);
    expect(submitted).toEqual([]);
  });

  it("passes a duplicate the operator reports through as a no-op", async () => {
    const ref = coin(derived.script, P.amount);
    const id = await payment("paid", ref);
    const duplicating: typeof ports = {
      ...ports,
      submit: async () => ({ kind: "duplicate", reason: "VTXO_ALREADY_SPENT" }),
    };
    const report = await spends.submitPendingSpends(
      [{ paymentId: id, action: "claim", coin: ref }],
      { deadline: Date.now() + 30_000, ports: duplicating }
    );
    expect(outcomes(report)).toEqual(["claim:duplicate"]);
  });

  it("skips a swept or expired coin", async () => {
    const swept = coin(derived.script, P.amount, { isSwept: true });
    const expired = coin(derived.script, P.amount, { expiresAt: new Date(Date.now() - MINUTE) });
    const id = await payment("paid", swept);
    const report = await run([
      { paymentId: id, action: "claim", coin: swept },
      { paymentId: id, action: "claim", coin: expired },
    ]);
    expect(outcomes(report)).toEqual(["claim:skipped", "claim:skipped"]);
    expect(submitted).toEqual([]);
  });

  it("isolates failures: one refused submission does not stop the others", async () => {
    const a = coin(derived.script, 500);
    const b = coin(derived.script, 600);
    const id = await payment("paid", coin(derived.script, P.amount));
    failWith.set(`bounce:${a}`, new Error("OP_NUMEQUALVERIFY failed"));
    const report = await run([
      { paymentId: id, action: "bounce", coin: a },
      { paymentId: id, action: "bounce", coin: b },
    ]);
    expect(outcomes(report)).toEqual(["bounce:failed", "bounce:submitted"]);
    expect(report.results[0].detail).toMatch(/OP_NUMEQUALVERIFY/);
  });

  it("submits a spend listed twice once", async () => {
    const ref = coin(derived.script, P.amount);
    const id = await payment("paid", ref);
    const claim = { paymentId: id, action: "claim" as const, coin: ref };
    const report = await run([claim, { ...claim }]);
    expect(outcomes(report)).toEqual(["claim:submitted"]);
    expect(submitted).toHaveLength(1);
  });

  it("renews a coin with a claim pending only when the claim did not go through", async () => {
    const ok = coin(derived.script, P.amount);
    const stuck = coin(derived.script, P.amount + 1);
    const id = await payment("paid", ok);
    failWith.set(`claim:${stuck}`, new Error("operator down"));
    const report = await run([
      { paymentId: id, action: "claim", coin: ok },
      { paymentId: id, action: "renew", coin: ok },
      { paymentId: id, action: "claim", coin: stuck },
      { paymentId: id, action: "renew", coin: stuck },
    ]);
    expect(
      report.results.map((r) => `${r.action}:${r.coin === ok ? "ok" : "stuck"}:${r.outcome}`)
    ).toEqual([
      "claim:ok:submitted",
      "claim:stuck:failed",
      "renew:ok:skipped",
      "renew:stuck:submitted",
    ]);
  });

  it("caps the Arkade transactions per run and defers the rest", async () => {
    const id = await payment("paid", coin(derived.script, P.amount));
    const pending: PendingSpend[] = [];
    for (let i = 0; i < spends.MAX_TX_SPENDS_PER_RUN + 3; i++) {
      pending.push({ paymentId: id, action: "bounce", coin: coin(derived.script, 500 + i) });
    }
    const report = await run(pending);
    const counts = report.results.reduce<Record<string, number>>(
      (acc, r) => ({ ...acc, [r.outcome]: (acc[r.outcome] ?? 0) + 1 }),
      {}
    );
    expect(counts).toEqual({ submitted: spends.MAX_TX_SPENDS_PER_RUN, deferred: 3 });
  });

  it("defers everything past the deadline", async () => {
    const ref = coin(derived.script, P.amount);
    const id = await payment("paid", ref);
    const report = await run(
      [
        { paymentId: id, action: "claim", coin: ref },
        { paymentId: id, action: "renew", coin: ref },
      ],
      Date.now() - 1
    );
    expect(outcomes(report)).toEqual(["claim:deferred", "renew:deferred"]);
    expect(submitted).toEqual([]);
  });

  it("refuses a spend of an unknown payment", async () => {
    const ref = coin(derived.script, P.amount);
    const report = await run([{ paymentId: "pay_nope", action: "claim", coin: ref }]);
    expect(outcomes(report)).toEqual(["claim:refused"]);
  });
});
