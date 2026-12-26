import { ProviderUnavailableError } from "@arkade-os/sdk";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingSpend } from "@/lib/backend/mutations-sync";
import { readContractArtifacts } from "@/lib/contract/artifacts";
import { deriveContract, type DerivedContract } from "@/lib/contract/derive";
import { OPERATOR, PAYMENT_PARAMS } from "@/lib/contract/fixtures";
import {
  CoinBusyError,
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
  vi.restoreAllMocks();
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

  it("flags unspendable a spend the builder refuses", async () => {
    // A disputed coin worth fee + 329: the fallback's buyer output would be below dust.
    const ref = coin(derived.disputeScript, P.fee + 329);
    const id = await payment("disputed", ref);
    const report = await run([{ paymentId: id, action: "fallback", coin: ref }]);
    expect(outcomes(report)).toEqual(["fallback:refused"]);
    expect(report.results[0].detail).toMatch(/dust/);
    expect(submitted).toEqual([]);
    const row = await db.payment.findUniqueOrThrow({ where: { id } });
    expect(row.flags).toBe("unspendable");
  });

  it.each(["getCoin", "submit"] as const)(
    "ends at the deadline when %s never answers, and blames no spend",
    async (call) => {
      const ref = coin(derived.script, P.amount);
      const id = await payment("paid", ref);
      const started = Date.now();
      const report = await spends.submitPendingSpends(
        [{ paymentId: id, action: "claim", coin: ref }],
        { deadline: started + 100, ports: { ...ports, [call]: () => new Promise(() => {}) } }
      );
      expect(Date.now() - started).toBeLessThan(4_000);
      expect(report.results).toEqual([
        expect.objectContaining({ outcome: "failed", unavailable: true }),
      ]);
      const [attempt] = await db.spendAttempt.findMany({ where: { paymentId: id } });
      expect(attempt.failures).toBe(0);
    }
  );

  it("takes a merchant's settlements the longest due first", async () => {
    const pending: PendingSpend[] = [];
    for (const hours of [1, 3, 2]) {
      const ref = coin(derived.script, P.amount);
      const id = await payment("paid", ref);
      await db.payment.update({
        where: { id },
        data: { claimAt: new Date(Date.now() - hours * 60 * MINUTE) },
      });
      pending.push({ paymentId: id, action: "claim", coin: ref });
    }
    const report = await run(pending);
    const [one, three, two] = pending;
    expect(report.results.map((r) => r.coin)).toEqual([three.coin, two.coin, one.coin]);
  });

  it("leaves renewals to the renew route (never submits one)", async () => {
    const ref = coin(derived.script, P.amount);
    const id = await payment("paid", ref);
    const report = await run([
      { paymentId: id, action: "renew", coin: ref },
      { paymentId: id, action: "claim", coin: ref },
    ]);
    expect(outcomes(report)).toEqual(["claim:submitted"]);
    expect(submitted.map((s) => s.fn)).toEqual(["claim"]);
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

  it("leaves an unrolled coin alone: no submission, and never spend_failing", async () => {
    // What the stored spends of a payment that could not be read would list, run after run.
    const p = await claimOf({ isUnrolled: true });
    for (let i = 0; i <= spends.FAILING_AFTER; i++) {
      expect(outcomes(await run([p]))).toEqual(["claim:duplicate"]);
    }
    expect(submitted).toEqual([]);
    expect((await db.payment.findUniqueOrThrow({ where: { id: p.paymentId } })).flags).toBeNull();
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

  const attempts = () => db.spendAttempt.findMany({ orderBy: { lastAttemptAt: "asc" } });
  const claimOf = async (extra: Partial<SpendCoin> = {}): Promise<PendingSpend> => {
    const ref = coin(derived.script, P.amount, extra);
    return { paymentId: await payment("paid", ref), action: "claim", coin: ref };
  };

  it("counts only submitted spends toward the cap: stuck coins do not defer the others", async () => {
    const pending: PendingSpend[] = [];
    for (let i = 0; i < spends.MAX_TX_SPENDS_PER_RUN; i++) {
      pending.push(await claimOf({ isSwept: true }));
      const failing = await claimOf();
      failWith.set(`claim:${failing.coin}`, new Error("operator says no"));
      pending.push(failing);
    }
    const good = await claimOf();
    const report = await run([...pending, good]);
    expect(report.results.find((r) => r.coin === good.coin)?.outcome).toBe("submitted");
    expect(report.results.some((r) => r.outcome === "deferred")).toBe(false);
  });

  it("does not retry the stuck spends first: new ones go before them", async () => {
    const stuck: PendingSpend[] = [];
    for (let i = 0; i < 4; i++) stuck.push(await claimOf({ isSwept: true }));
    await run(stuck);
    const good = await claimOf();
    const report = await run([...stuck, good]);
    expect(report.results[0]).toMatchObject({ coin: good.coin, outcome: "submitted" });
  });

  it("retries the least recently attempted first", async () => {
    const [a, b, c] = [
      await claimOf({ isSwept: true }),
      await claimOf({ isSwept: true }),
      await claimOf({ isSwept: true }),
    ];
    for (const p of [b, c, a]) await run([p]);
    const report = await run([a, b, c]);
    expect(report.results.map((r) => r.coin)).toEqual([b.coin, c.coin, a.coin]);
  });

  it("gives retries and bounces a turn while new claims keep coming", async () => {
    const retry = await claimOf();
    failWith.set(`claim:${retry.coin}`, new Error("timeout"));
    await run([retry]);
    failWith.clear();
    const pending: PendingSpend[] = [];
    for (let i = 0; i < spends.MAX_TX_SPENDS_PER_RUN + 2; i++) pending.push(await claimOf());
    const small = coin(derived.script, 500);
    const bounce: PendingSpend = { paymentId: retry.paymentId, action: "bounce", coin: small };
    const report = await run([...pending, bounce, retry]);
    const done = report.results.filter((r) => r.outcome === "submitted").map((r) => r.coin);
    expect(done).toHaveLength(spends.MAX_TX_SPENDS_PER_RUN);
    expect(done).toContain(retry.coin);
    expect(done).toContain(small);
  });

  it("takes turns between merchants", async () => {
    const flood: PendingSpend[] = [];
    for (let i = 0; i < spends.MAX_TX_SPENDS_PER_RUN + 2; i++) flood.push(await claimOf());
    merchantPubkey = await merchant();
    const other = await claimOf();
    const report = await run([...flood, other]);
    expect(report.results.slice(0, 2).map((r) => r.coin)).toContain(other.coin);
  });

  it("flags spend_failing after many failures in a row, and a success starts over", async () => {
    const p = await claimOf();
    failWith.set(`claim:${p.coin}`, new Error("operator says no"));
    const flags = async () =>
      (await db.payment.findUniqueOrThrow({ where: { id: p.paymentId } })).flags;
    for (let i = 1; i < spends.FAILING_AFTER; i++) await run([p]);
    expect(await flags()).toBeNull();
    expect(await attempts()).toMatchObject([{ coin: p.coin, failures: spends.FAILING_AFTER - 1 }]);
    await run([p]);
    expect(await flags()).toBe("spend_failing");

    failWith.clear();
    await run([p]);
    expect(await attempts()).toMatchObject([{ coin: p.coin, failures: 0 }]);
  });

  it("a coin held by a renewal is busy, not done: flagged once it lasts, and no outage", async () => {
    // Three payments held at once: refusals of three would read as an operator outage.
    const held = [await claimOf(), await claimOf(), await claimOf()];
    for (const p of held) failWith.set(`claim:${p.coin}`, new CoinBusyError("already registered"));
    for (let i = 1; i < spends.FAILING_AFTER; i++) {
      expect(outcomes(await run(held))).toEqual(["claim:busy", "claim:busy", "claim:busy"]);
    }
    expect(await flagsOf(held[0])).toBeNull();
    await run(held);
    for (const p of held) expect(await flagsOf(p)).toBe("spend_failing");
  });

  const flagsOf = async (p: PendingSpend) =>
    (await db.payment.findUniqueOrThrow({ where: { id: p.paymentId } })).flags;

  it("an operator outage counts against no spend", async () => {
    const pending = [await claimOf(), await claimOf(), await claimOf()];
    for (const p of pending) {
      failWith.set(`claim:${p.coin}`, new ProviderUnavailableError("arkade unavailable: 502"));
    }
    for (let i = 0; i < spends.FAILING_AFTER + 1; i++) await run(pending);
    for (const p of pending) expect(await flagsOf(p)).toBeNull();
    expect((await attempts()).map((a) => a.failures)).toEqual([0, 0, 0]);
  }, 20_000);

  it("nor does an indexer that cannot be read", async () => {
    const p = await claimOf();
    const down: typeof ports = {
      ...ports,
      getCoin: async () => {
        throw new Error("indexer down");
      },
    };
    await spends.submitPendingSpends([p], { deadline: Date.now() + 30_000, ports: down });
    expect(await attempts()).toMatchObject([{ coin: p.coin, failures: 0 }]);
  });

  it("nor a run in which the operator refuses every one of several payments", async () => {
    const pending = [await claimOf(), await claimOf(), await claimOf()];
    for (const p of pending) failWith.set(`claim:${p.coin}`, new Error("internal error"));
    await run(pending);
    expect((await attempts()).map((a) => a.failures)).toEqual([0, 0, 0]);
    // One accepted spend shows the operator works: the refusals are the spends' own.
    await run([...pending, await claimOf()]);
    const failures = (await attempts()).map((a) => a.failures).sort();
    expect(failures).toEqual([0, 1, 1, 1]);
  });

  it("alternates new bounces and retried ones", async () => {
    const id = await payment("paid", coin(derived.script, P.amount));
    let value = 500;
    const bounce = (): PendingSpend => ({
      paymentId: id,
      action: "bounce",
      coin: coin(derived.script, value++),
    });
    const honest = bounce();
    failWith.set(`bounce:${honest.coin}`, new Error("timeout"));
    await run([honest]);
    failWith.clear();
    const flood = Array.from({ length: spends.MAX_TX_SPENDS_PER_RUN + 5 }, bounce);
    const report = await run([...flood, honest]);
    expect(report.results.find((r) => r.coin === honest.coin)?.outcome).toBe("submitted");
  });

  it("reads the contract of a payment only when it is attempted", async () => {
    const pending: PendingSpend[] = [];
    for (let i = 0; i < 3; i++) pending.push(await claimOf());
    const many = vi.spyOn(db.payment, "findMany");
    const one = vi.spyOn(db.payment, "findUnique");
    try {
      await run(pending, Date.now() - 1);
      for (const [args] of many.mock.calls) expect(args?.select).not.toHaveProperty("artifact");
      expect(one).not.toHaveBeenCalled();
    } finally {
      many.mockRestore();
      one.mockRestore();
    }
  });

  it("forgets attempts nobody repeated for a month", async () => {
    const old = await claimOf();
    await run([old]);
    await db.spendAttempt.updateMany({
      data: { lastAttemptAt: new Date(Date.now() - 31 * 24 * 60 * MINUTE) },
    });
    const p = await claimOf();
    await run([p]);
    expect((await attempts()).map((a) => a.coin)).toEqual([p.coin]);
  });

  it("defers everything past the deadline", async () => {
    const ref = coin(derived.script, P.amount);
    const id = await payment("paid", ref);
    const report = await run(
      [
        { paymentId: id, action: "claim", coin: ref },
        { paymentId: id, action: "bounce", coin: coin(derived.script, 500) },
      ],
      Date.now() - 1
    );
    expect(outcomes(report)).toEqual(["claim:deferred", "bounce:deferred"]);
    expect(submitted).toEqual([]);
  });

  it("refuses a spend of an unknown payment", async () => {
    const ref = coin(derived.script, P.amount);
    const report = await run([{ paymentId: "pay_nope", action: "claim", coin: ref }]);
    expect(outcomes(report)).toEqual(["claim:refused"]);
  });
});

describe("renewPending", () => {
  /** An expiry inside the renewal window (a day, PAYMENT_PARAMS). */
  const inWindow = () => ({ expiresAt: new Date(Date.now() + 20 * 60 * MINUTE) });

  it("skips a coin whose window is not open, which the operator would refuse", async () => {
    const ref = coin(derived.script, P.amount);
    const id = await payment("paid", ref);
    const report = await renew([{ paymentId: id, action: "renew", coin: ref }]);
    expect(report.results).toEqual([
      expect.objectContaining({ outcome: "skipped", detail: "not in its renewal window yet" }),
    ]);
    expect(submitted).toEqual([]);
  });

  const HOUR = 60 * MINUTE;
  const renew = (pending: PendingSpend[], deadline = Date.now() + 30_000, with_ = ports) =>
    spends.renewPending(pending, { deadline, ports: with_ });

  it("a renewal of a coin already registered is busy: counted as not renewed", async () => {
    const ref = coin(derived.script, P.amount, inWindow());
    const id = await payment("paid", ref);
    failWith.set(`renew:${ref}`, new CoinBusyError("duplicated input"));
    const p: PendingSpend = { paymentId: id, action: "renew", coin: ref };
    const attempts = () => db.spendAttempt.findMany({ where: { action: "renew", coin: ref } });
    expect(outcomes(await renew([p]))).toEqual(["renew:busy"]);
    expect(outcomes(await renew([p]))).toEqual(["renew:busy"]);
    expect(await attempts()).toMatchObject([{ coin: ref, failures: 2 }]);
    failWith.clear();
    expect(outcomes(await renew([p]))).toEqual(["renew:submitted"]);
    expect(await attempts()).toMatchObject([{ coin: ref, failures: 0 }]);
  });

  it("renews a payment's coins at either script, one intent each, one at a time", async () => {
    const open = coin(derived.script, P.amount, inWindow());
    const disputed = coin(derived.disputeScript, P.amount, inWindow());
    const id = await payment("paid", open);
    let inFlight = 0;
    let most = 0;
    const counting: typeof ports = {
      ...ports,
      async submit(spend, options) {
        most = Math.max(most, ++inFlight);
        await new Promise((r) => setTimeout(r, 20));
        inFlight--;
        return ports.submit(spend, options);
      },
    };
    const report = await renew(
      [
        { paymentId: id, action: "renew", coin: open },
        { paymentId: id, action: "renew", coin: disputed },
      ],
      undefined,
      counting
    );
    expect(outcomes(report)).toEqual(["renew:submitted", "renew:submitted"]);
    expect(most).toBe(1);
    expect(submitted.map((s) => s.at)).toEqual(["open", "disputed"]);
    for (const s of submitted) {
      expect(s.outputs).toEqual([{ script: s.vtxo.script, amount: P.amount }]);
    }
  });

  /**
   * Ports whose renewals take a while. `started`: the coins in the order their attempts began (each
   * is recorded, one after the other, before it starts; the submissions themselves run together).
   */
  function slow(ms = 20) {
    const record = vi.spyOn(db.spendAttempt, "upsert");
    const seen = {
      get started() {
        return record.mock.calls.map(([args]) => args.create.coin as string);
      },
      reset: () => void record.mockClear(),
      most: 0,
    };
    let inFlight = 0;
    const slowPorts: typeof ports = {
      ...ports,
      async submit(spend, options) {
        seen.most = Math.max(seen.most, ++inFlight);
        await new Promise((r) => setTimeout(r, ms));
        inFlight--;
        return ports.submit(spend, options);
      },
    };
    return { seen, ports: slowPorts };
  }
  const renewal = async (
    expiresInHours: number,
    extra: Partial<SpendCoin> = {}
  ): Promise<PendingSpend> => {
    const expiresAt = new Date(Date.now() + expiresInHours * HOUR);
    const ref = coin(derived.script, P.amount, { expiresAt, ...extra });
    return { paymentId: await payment("paid", ref), action: "renew", coin: ref };
  };

  it("starts with the coins nearest to expiry, as the indexer reports them now", async () => {
    const [late, soon, mid] = [await renewal(20), await renewal(2), await renewal(9)];
    const { seen, ports: slowPorts } = slow();
    const report = await renew([late, soon, mid], undefined, slowPorts);
    expect(seen.started).toEqual([soon.coin, mid.coin, late.coin]);
    // Reported in the order they were listed.
    expect(report.results.map((r) => r.coin)).toEqual([late.coin, soon.coin, mid.coin]);
  });

  it("renews the coins of different payments together, within the concurrency", async () => {
    const pending: PendingSpend[] = [];
    for (let i = 0; i < spends.RENEW_CONCURRENCY + 3; i++) pending.push(await renewal(10));
    const { seen, ports: slowPorts } = slow(50);
    const report = await renew(pending, undefined, slowPorts);
    expect(seen.most).toBe(spends.RENEW_CONCURRENCY);
    expect(new Set(seen.started).size).toBe(pending.length);
    expect(report.results.every((r) => r.outcome === "submitted")).toBe(true);
  });

  it("a merchant's coins beyond its share wait for everyone else's", async () => {
    const flood: PendingSpend[] = [];
    for (let i = 0; i < spends.RENEWALS_PER_MERCHANT + 2; i++)
      flood.push(await renewal(13 + i / 10));
    merchantPubkey = await merchant();
    const other = await renewal(20);
    const { seen, ports: slowPorts } = slow();
    const report = await renew([...flood, other], undefined, slowPorts);
    expect(seen.started.indexOf(other.coin)).toBe(spends.RENEWALS_PER_MERCHANT);
    // The share is not a waste: the rest is renewed with the time left.
    expect(report.results.every((r) => r.outcome === "submitted")).toBe(true);
  });

  it("a coin about to expire goes before everyone's others, even beyond the share", async () => {
    const urgent: PendingSpend[] = [];
    for (let i = 0; i < spends.RENEWALS_PER_MERCHANT; i++) urgent.push(await renewal(0.2));
    const last = await renewal(0.5);
    merchantPubkey = await merchant();
    const other = await renewal(23);
    const { seen, ports: slowPorts } = slow();
    await renew([other, ...urgent, last], undefined, slowPorts);
    expect(seen.started.indexOf(last.coin)).toBe(spends.RENEWALS_PER_MERCHANT);
    expect(seen.started.at(-1)).toBe(other.coin);
  });

  /** Ports whose renewals of `hung` coins never answer, not even to an abort. */
  const hanging = (hung: PendingSpend[]): typeof ports => ({
    ...ports,
    submit: (spend, options) =>
      hung.some((p) => p.coin === `${spend.vtxo.txid}:${spend.vtxo.vout}`)
        ? new Promise(() => {})
        : ports.submit(spend, options),
  });
  const short = { timeoutMs: 100, graceMs: 50 };

  it("one merchant's hung renewals leave slots to the others", async () => {
    const hung: PendingSpend[] = [];
    for (let i = 0; i < spends.RENEW_CONCURRENCY; i++) hung.push(await renewal(13));
    merchantPubkey = await merchant();
    const good = await renewal(20);
    let goodAt = 0;
    const base = hanging(hung);
    const started = Date.now();
    await spends.renewPending([...hung, good], {
      deadline: started + 5_000,
      ports: {
        ...base,
        submit: (spend, options) => {
          if (`${spend.vtxo.txid}:${spend.vtxo.vout}` === good.coin) goodAt = Date.now();
          return base.submit(spend, options);
        },
      },
      timeoutMs: 1_000,
      graceMs: 50,
    });
    expect(goodAt - started).toBeLessThan(900);
  });

  it("gives up on hung renewals and goes on with the rest", async () => {
    const hung: PendingSpend[] = [];
    for (let i = 0; i < spends.RENEW_CONCURRENCY; i++) {
      hung.push(await renewal(1));
      merchantPubkey = await merchant();
    }
    const good = await renewal(20);
    const report = await spends.renewPending([...hung, good], {
      deadline: Date.now() + 5_000,
      ports: hanging(hung),
      ...short,
    });
    expect(report.results.map((r) => r.outcome)).toEqual([
      ...hung.map(() => "failed"),
      "submitted",
    ]);
  });

  it("never renews another coin of a payment whose renewal hangs", async () => {
    const first = await renewal(1);
    const second: PendingSpend = {
      ...first,
      coin: coin(derived.script, P.amount, { expiresAt: new Date(Date.now() + 2 * HOUR) }),
    };
    const report = await spends.renewPending([first, second], {
      deadline: Date.now() + 5_000,
      ports: hanging([first]),
      ...short,
    });
    expect(report.results.map((r) => r.outcome)).toEqual(["failed", "deferred"]);
  });

  it("a coin whose renewal just failed no longer goes first, but still gets a turn", async () => {
    const failed = await renewal(1);
    failWith.set(`renew:${failed.coin}`, new Error("operator says no"));
    await renew([failed]);
    const others: PendingSpend[] = [];
    for (let i = 0; i < 6; i++) {
      merchantPubkey = await merchant();
      others.push(await renewal(13 + i));
    }
    const { seen, ports: slowPorts } = slow();
    failWith.clear();
    await renew([failed, ...others], undefined, slowPorts);
    expect(seen.started.indexOf(failed.coin)).toBe(3);
    // It went through: next time it is ordered by its expiry again.
    seen.reset();
    await renew([failed, ...others], undefined, slowPorts);
    expect(seen.started[0]).toBe(failed.coin);
  });

  it("coins that cannot be renewed do not use up a merchant's share", async () => {
    const pending: PendingSpend[] = [];
    for (let i = 0; i < spends.RENEWALS_PER_MERCHANT; i++) {
      pending.push(await renewal(1, { isSwept: true }));
    }
    const mine = await renewal(5);
    merchantPubkey = await merchant();
    const other = await renewal(10);
    const { seen, ports: slowPorts } = slow();
    await renew([...pending, mine, other], undefined, slowPorts);
    expect(seen.started.slice(0, 2)).toEqual([mine.coin, other.coin]);
  });

  it("aborts every renewal in flight at the deadline", async () => {
    const pending = [await renewal(5), await renewal(6)];
    const waiting: typeof ports = {
      ...ports,
      submit: (_spend, { signal }) =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true })
        ),
    };
    const report = await renew(pending, Date.now() + 300, waiting);
    expect(outcomes(report)).toEqual(["renew:failed", "renew:failed"]);
  });

  it("ignores the other actions", async () => {
    const ref = coin(derived.script, P.amount);
    const id = await payment("paid", ref);
    const report = await renew([{ paymentId: id, action: "bounce", coin: ref }]);
    expect(report.results).toEqual([]);
    expect(submitted).toEqual([]);
  });

  it("flags renew_fee and spends nothing when the operator charges for a renewal", async () => {
    const ref = coin(derived.script, P.amount, inWindow());
    const id = await payment("paid", ref);
    failWith.set(`renew:${ref}`, new RenewFeeError(2));
    const report = await renew([{ paymentId: id, action: "renew", coin: ref }]);
    expect(outcomes(report)).toEqual(["renew:renew_fee"]);
    expect(submitted).toEqual([]);
    const row = await db.payment.findUniqueOrThrow({ where: { id } });
    expect(row.flags).toBe("renew_fee");
  });

  it("holds a coin the tick is also spending, unless it is overdue", async () => {
    const claimed = coin(derived.script, P.amount, { expiresAt: new Date(Date.now() + 20 * HOUR) });
    const overdue = coin(derived.script, P.amount + 1, {
      expiresAt: new Date(Date.now() + 6 * HOUR),
    });
    const id = await payment("paid", claimed);
    const report = await renew([
      { paymentId: id, action: "claim", coin: claimed },
      { paymentId: id, action: "renew", coin: claimed },
      { paymentId: id, action: "claim", coin: overdue },
      { paymentId: id, action: "renew", coin: overdue },
    ]);
    expect(
      report.results.map((r) => `${r.coin === claimed ? "claimed" : "overdue"}:${r.outcome}`)
    ).toEqual(["claimed:skipped", "overdue:submitted"]);
    expect(submitted.map((s) => s.vtxo.value)).toEqual([P.amount + 1]);
  });

  it("aborts a renewal at the deadline and starts no other", async () => {
    const a = coin(derived.script, P.amount, inWindow());
    const b = coin(derived.script, P.amount + 1, inWindow());
    const id = await payment("paid", a);
    const waiting: typeof ports = {
      ...ports,
      // A renewal waiting for a batch that never comes before the deadline.
      submit: (_spend, { signal }) =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true })
        ),
    };
    const started = Date.now();
    const report = await renew(
      [
        { paymentId: id, action: "renew", coin: a },
        { paymentId: id, action: "renew", coin: b },
      ],
      Date.now() + 150,
      waiting
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(outcomes(report)).toEqual(["renew:failed", "renew:deferred"]);
    expect(report.results[0].detail).toMatch(/abort|timeout/i);
  });

  it("defers every renewal past the deadline", async () => {
    const ref = coin(derived.script, P.amount);
    const id = await payment("paid", ref);
    const report = await renew([{ paymentId: id, action: "renew", coin: ref }], Date.now() - 1);
    expect(outcomes(report)).toEqual(["renew:deferred"]);
    expect(submitted).toEqual([]);
  });
});
