import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ArkAddress } from "@arkade-os/sdk";
import { base64, hex } from "@scure/base";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { WatchedCoin } from "@/lib/contract/classify";
import { readContractArtifacts } from "@/lib/contract/artifacts";
import { CONTRACT_VERSIONS } from "@/lib/contract/versions";
import { deriveContract, offlineClient, type DeriveOperator } from "@/lib/contract/derive";
import { OPERATOR, PAYMENT_PARAMS } from "@/lib/contract/fixtures";
import type { PaymentParams } from "@/lib/contract/params";
import {
  PAYMENT_TERMS_FIELDS,
  paymentTermsMac,
  type PaymentTerms,
} from "@/lib/crypto/payment-seal";
import { sealValue } from "@/lib/crypto/symmetric";
import { buildSpend, buildUnsignedTx } from "@/lib/contract/spend";
import { DELIVERY_BATCH } from "@/lib/webhooks/deliver";
import { testQuote } from "@/test/dia-oracle";
import { testKey } from "@/test/sign-request";

// The Arkade indexer is the only network boundary: an in-memory one, filled per test with coins
// (as `getVtxos` reports them) and Arkade transactions (as `getVirtualTxs` returns them).
type FakeCoin = WatchedCoin & {
  createdAt: Date;
  expiresAt?: Date;
  isSpent?: boolean;
  isSwept?: boolean;
  isUnrolled: boolean;
  status: { confirmed: boolean };
};
const chain = vi.hoisted(() => ({
  coins: [] as unknown[],
  txs: new Map<string, string>(),
  getVtxosCalls: [] as string[][],
  outpointCalls: [] as string[][],
  /** Reads by outpoint throw. */
  failOutpoints: false,
  /** How long each `getVirtualTxs` call takes (Infinity: it never answers). */
  txDelayMs: 0,
  failTxs: false,
  /** Scripts whose `getVtxos` batch throws. */
  failScripts: new Set<string>(),
  /** Scripts whose `getVtxos` batch never answers. */
  hangScripts: new Set<string>(),
  /** Scripts with endless history (spent coins): read whole they never end, page after page. */
  stuffedScripts: new Set<string>(),
}));
vi.mock("@/lib/ark/indexer", () => ({
  getIndexer: () => ({
    async getVtxos(opts: {
      scripts?: string[];
      outpoints?: { txid: string; vout: number }[];
      spendableOnly?: boolean;
      pageIndex?: number;
      pageSize?: number;
    }) {
      const all = chain.coins as FakeCoin[];
      if (opts.outpoints) {
        chain.outpointCalls.push(opts.outpoints.map((o) => `${o.txid}:${o.vout}`));
        if (chain.failOutpoints) throw new Error("indexer down");
        const wanted = new Set(chain.outpointCalls.at(-1));
        return { vtxos: all.filter((c) => wanted.has(`${c.txid}:${c.vout}`)) };
      }
      const scripts = opts.scripts ?? [];
      chain.getVtxosCalls.push(scripts);
      if (scripts.some((s) => chain.failScripts.has(s))) throw new Error("indexer down");
      if (scripts.some((s) => chain.hangScripts.has(s))) await new Promise(() => {});
      const stuffed = scripts.find((s) => chain.stuffedScripts.has(s));
      if (stuffed && !opts.spendableOnly) {
        // The SDK pages a query with no page out itself: a thousand requests before it answers.
        if (opts.pageIndex === undefined) await new Promise(() => {});
        await new Promise((r) => setTimeout(r, 5));
        const index = Math.max(1, opts.pageIndex ?? 1);
        const vtxos = Array.from({ length: opts.pageSize ?? 500 }, (_, i) => ({
          txid: "f" + (index * 1_000 + i).toString(16).padStart(63, "0"),
          vout: 0,
          value: 400,
          script: stuffed,
          createdAt: new Date(0),
          isSpent: true,
          spentBy: "ab".repeat(32),
          arkTxId: "cd".repeat(32),
        }));
        return { vtxos, page: { current: index, next: index + 1, total: 1_000 } };
      }
      return {
        vtxos: all.filter(
          (c) =>
            scripts.includes(c.script) &&
            (!opts.spendableOnly || !(c.isSpent || c.isSwept || c.settledBy || c.arkTxId))
        ),
      };
    },
    async getVirtualTxs(txids: string[]) {
      if (chain.failTxs) throw new Error("not found");
      if (chain.txDelayMs === Infinity) await new Promise(() => {});
      if (chain.txDelayMs > 0) await new Promise((r) => setTimeout(r, chain.txDelayMs));
      return { txs: txids.flatMap((id) => (chain.txs.has(id) ? [chain.txs.get(id)!] : [])) };
    },
  }),
}));

// The oracle of a late payment's rate (rates.db.test.ts covers the reads themselves).
const fixRate = vi.hoisted(() => vi.fn<(currency: string) => Promise<unknown>>());
vi.mock("@/lib/backend/rates", async (original) => ({
  ...(await original<typeof import("@/lib/backend/rates")>()),
  fixRate,
}));

// The tick hands the pending spends to `submitPendingSpends` (tested on its own in
// mutations-spends.db.test.ts): recorded here, never submitted.
const spendCalls = vi.hoisted(() => [] as unknown[][]);
const spendFailure = vi.hoisted(() => ({ error: null as Error | null }));
/** What the operator does when a renewal is submitted. */
const renewHook = vi.hoisted(() => ({ run: null as ((coin: string) => void) | null }));
const renewCalls = vi.hoisted(() => [] as { pending: unknown[]; deadline: number }[]);
vi.mock("@/lib/backend/mutations-spends", () => ({
  submitPendingSpends: async (pending: { paymentId: string; action: string; coin: string }[]) => {
    if (spendFailure.error) throw spendFailure.error;
    spendCalls.push(pending);
    return { results: pending.map((p) => ({ ...p, outcome: "submitted", txid: "t" })) };
  },
  renewPending: async (
    pending: { paymentId: string; action: string; coin: string }[],
    options: { deadline: number }
  ) => {
    renewCalls.push({ pending, deadline: options.deadline });
    const renewals = pending.filter((p) => p.action === "renew");
    for (const { coin } of renewals) renewHook.run?.(coin);
    return { results: renewals.map((p) => ({ ...p, outcome: "submitted", txid: "c" })) };
  },
}));

type Db = typeof import("@/db").db;
let db: Db;
let sync: typeof import("@/lib/backend/mutations-sync");
let tick: typeof import("@/lib/tick");
let lists: typeof import("@/lib/backend/watch-list");
let syncWithin: typeof import("@/lib/backend/sync-within").syncWithin;
let queries: typeof import("@/lib/backend/query-payments");
let SYNC_GET: typeof import("@/app/api/pay/[id]/sync/route").GET;
let SYNC_POST: typeof import("@/app/api/pay/[id]/sync/route").POST;
let TICK_GET: typeof import("@/app/api/internal/tick/route").GET;
let RENEW_GET: typeof import("@/app/api/internal/renew/route").GET;
let renew: typeof import("@/lib/renew");

const CRON_SECRET = "test-cron-secret-0123456789";

beforeAll(async () => {
  process.env.CRON_SECRET = CRON_SECRET;
  ({ db } = await import("@/db"));
  sync = await import("@/lib/backend/mutations-sync");
  tick = await import("@/lib/tick");
  lists = await import("@/lib/backend/watch-list");
  ({ syncWithin } = await import("@/lib/backend/sync-within"));
  queries = await import("@/lib/backend/query-payments");
  ({ GET: SYNC_GET, POST: SYNC_POST } = await import("@/app/api/pay/[id]/sync/route"));
  ({ GET: TICK_GET } = await import("@/app/api/internal/tick/route"));
  ({ GET: RENEW_GET } = await import("@/app/api/internal/renew/route"));
  renew = await import("@/lib/renew");
});

let merchantPubkey: string;
beforeEach(async () => {
  await db.payment.deleteMany();
  chain.coins = [];
  chain.txs.clear();
  chain.getVtxosCalls = [];
  chain.failScripts.clear();
  chain.hangScripts.clear();
  chain.stuffedScripts.clear();
  chain.outpointCalls = [];
  chain.failOutpoints = false;
  renewHook.run = null;
  chain.txDelayMs = 0;
  chain.failTxs = false;
  spendCalls.length = 0;
  renewCalls.length = 0;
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
const paymentId = () => `pay_${(++seq).toString(16).padStart(32, "0")}`;

type Status = "created" | "awaiting_payment" | "paid" | "disputed" | "expired" | "released";

let derivedParams: Awaited<ReturnType<typeof deriveContract>> | undefined;

/** A registered payment of PAYMENT_PARAMS (amount 100,000, maxRenewFee 200: budget 800). */
async function registered(
  status: Status = "awaiting_payment",
  extra: Record<string, unknown> = {}
) {
  derivedParams ??= await deriveContract(PAYMENT_PARAMS, OPERATOR);
  const derived = derivedParams;
  const id = paymentId();
  await db.payment.create({
    data: {
      id,
      merchantPubkey,
      nonce: "00".repeat(32),
      amount: PAYMENT_PARAMS.amount,
      fee: PAYMENT_PARAMS.fee,
      feeBps: 100,
      description: "Two coffees",
      successUrl: "https://shop.example/ok",
      cancelUrl: "https://shop.example/cancel",
      status,
      ...readContractArtifacts(),
      contractAddress: derived.address,
      contractParams: JSON.stringify(PAYMENT_PARAMS),
      disputeScript: derived.disputeScript,
      contractLeaves: JSON.stringify(derived.leaves),
      claimAt: new Date(PAYMENT_PARAMS.claimAt * 1000),
      arbitrateBy: new Date(PAYMENT_PARAMS.arbitrateBy * 1000),
      expiresAt: new Date(Date.now() + 30 * MINUTE),
      ...extra,
    },
  });
  return { id, openScript: derived.script, disputeScript: derived.disputeScript };
}

let coinSeq = 0;
function coin(script: string, value: number, extra: Partial<FakeCoin> = {}): FakeCoin {
  const c: FakeCoin = {
    txid: (++coinSeq).toString(16).padStart(64, "0"),
    vout: 0,
    value,
    script,
    createdAt: new Date(Date.now() - MINUTE),
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * MINUTE),
    isSpent: false,
    isSwept: false,
    isUnrolled: false,
    status: { confirmed: true },
    ...extra,
  };
  chain.coins.push(c);
  return c;
}

const row = (id: string) => db.payment.findUniqueOrThrow({ where: { id } });

// ---------------------------------------------------------------------------------------------
// Real spends (src/lib/contract/__fixtures__): a payment row built around the fixture's coin.
type TxFixture = {
  name: string;
  contract: "open" | "disputed";
  function: string;
  txid: string;
  leafFromFinalArtifact: boolean;
  params: PaymentParams;
  operator: DeriveOperator;
  coin: WatchedCoin & { createdAt: string; expiresAt: string };
  leaf: string;
  outputs: { script: string; amount: number }[];
  psbt: string;
};
const FIXTURES = join(process.cwd(), "src/lib/contract/__fixtures__");
const fixture = <T = TxFixture>(name: string) =>
  JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8")) as T;

/** The Arkade address of a `5120…` script on the fixture's operator. */
function addressOf(script: string, operator: DeriveOperator) {
  const server = hex.decode(operator.signerPubkey).slice(1);
  return new ArkAddress(server, hex.decode(script).slice(2), "tark").encode();
}

/**
 * A payment whose stored contract is the fixture's: the coin's script as the open (or disputed)
 * script, and the leaves derived from the recorded params (the spent leaf as revealed when the
 * artifact cannot reproduce it, see classify.test.ts). The recorded spends ran on the first
 * contract version (contracts/archive/v1), which the payment stores.
 */
async function fromFixture(f: TxFixture, status: Status, openScript?: string) {
  const v1 = CONTRACT_VERSIONS.find((v) => v.label === "v1")!;
  const derived = await deriveContract(f.params, f.operator, v1);
  const leaves = derived.leaves;
  if (!f.leafFromFinalArtifact) leaves[f.contract as "open"][f.function] = f.leaf;
  const open = f.contract === "open" ? f.coin.script : (openScript ?? derived.script);
  const disputed =
    f.contract === "disputed"
      ? f.coin.script
      : f.function === "dispute"
        ? f.outputs[0].script
        : derived.disputeScript;
  const id = paymentId();
  await db.payment.create({
    data: {
      id,
      merchantPubkey,
      nonce: "00".repeat(32),
      amount: f.params.amount,
      fee: f.params.fee,
      feeBps: 100,
      description: f.name,
      successUrl: "https://shop.example/ok",
      cancelUrl: "https://shop.example/cancel",
      status,
      artifact: v1.artifact,
      disputedArtifact: v1.disputedArtifact,
      contractAddress: addressOf(open, f.operator),
      contractParams: JSON.stringify(f.params),
      disputeScript: disputed,
      contractLeaves: JSON.stringify(leaves),
      expiresAt: new Date(Date.now() - 60 * MINUTE),
      paidAt: new Date(f.coin.createdAt),
      paidAmount: BigInt(f.coin.value),
      coinOutpoint: `${f.coin.txid}:${f.coin.vout}`,
      txids: JSON.stringify([f.coin.txid]),
    },
  });
  return id;
}

/** Put the fixture's coin (spent by its transaction) and that transaction on the fake chain. */
function onChain(f: TxFixture) {
  chain.coins.push({
    ...f.coin,
    createdAt: new Date(f.coin.createdAt),
    expiresAt: new Date(f.coin.expiresAt),
    status: { confirmed: true },
  });
  chain.txs.set(f.txid, f.psbt);
}

// ---------------------------------------------------------------------------------------------
describe("transition", () => {
  it("moves the status when the row is in `from`, with the patch", async () => {
    const { id } = await registered("awaiting_payment");
    const paidAt = new Date("2026-12-09T10:00:00Z");
    expect(
      await sync.transition(id, "awaiting_payment", "paid", { paidAt, paidAmount: BigInt(1) })
    ).toBe(true);
    expect(await row(id)).toMatchObject({ status: "paid", paidAt, paidAmount: BigInt(1) });
  });

  it("returns false when the row is not in `from` (another run won)", async () => {
    const { id } = await registered("paid");
    expect(await sync.transition(id, "awaiting_payment", "paid", { paidAmount: BigInt(5) })).toBe(
      false
    );
    expect((await row(id)).paidAmount).toBeNull();
  });

  it("refuses a transition the status machine forbids", async () => {
    const { id } = await registered("created");
    await expect(sync.transition(id, "created", "paid", {})).rejects.toThrow(/created → paid/);
    expect((await row(id)).status).toBe("created");
  });

  it("lets exactly one of two concurrent transitions win (Review Focus 5)", async () => {
    for (let i = 0; i < 5; i++) {
      const { id } = await registered("awaiting_payment");
      const results = await Promise.all([
        sync.transition(id, "awaiting_payment", "paid", { paidAmount: BigInt(100_000) }),
        sync.transition(id, "awaiting_payment", "paid", { paidAmount: BigInt(100_001) }),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
      const { status, paidAmount } = await row(id);
      expect(status).toBe("paid");
      expect(paidAmount).toBe(BigInt(results[0] ? 100_000 : 100_001));
    }
  });
});

describe("syncPayment: funding (Review Focus 2)", () => {
  it("leaves awaiting_payment on a coin below the funded predicate, a bounce candidate", async () => {
    const { id, openScript } = await registered();
    const short = coin(openScript, 100_000 - 801); // budget 4 x 200 = 800
    const result = await sync.syncPayment(id);
    expect(result.transitions).toEqual([]);
    expect(result.pending).toEqual([
      { paymentId: id, action: "bounce", coin: `${short.txid}:${short.vout}` },
    ]);
    expect(await row(id)).toMatchObject({
      status: "awaiting_payment",
      paidAt: null,
      paidAmount: null,
    });
  });

  it("is underpaid, not paid, at the bottom of the funded band: no bounce queued (R-P2-27)", async () => {
    const { id, openScript } = await registered();
    const band = coin(openScript, 100_000 - 800);
    const result = await sync.syncPayment(id);
    expect(result).toMatchObject({ transitions: [], pending: [], skipped: [] });
    expect(await row(id)).toMatchObject({
      status: "awaiting_payment",
      paidAt: null,
      paidAmount: BigInt(99_200),
      coinOutpoint: `${band.txid}:0`,
      flags: "underpaid",
      txids: JSON.stringify([band.txid]),
    });
  });

  describe("a sound full coin takes the place of one that cannot make the payment paid", () => {
    const ASSETS = [{ assetId: "ab".repeat(34), amount: BigInt(7) }];

    it.each<[string, number, Partial<FakeCoin>, string, boolean]>([
      ["carrying an asset", 100_000, { assets: ASSETS }, "carries_asset,extra_coin", true],
      ["short of the amount", 99_500, {}, "extra_coin,underpaid", true],
      ["unrolled", 100_000, { isUnrolled: true }, "unrolled", false],
      ["swept", 100_000, { isSwept: true }, "coin_at_risk,extra_coin,swept", true],
    ])("across two runs, after a coin %s", async (_label, value, extra, flags, listed) => {
      const { id, openScript } = await registered();
      const bad = coin(openScript, value, extra);
      await sync.syncPayment(id);
      expect(await row(id)).toMatchObject({
        status: "awaiting_payment",
        coinOutpoint: `${bad.txid}:0`,
      });

      const good = coin(openScript, 100_050);
      const result = await sync.syncPayment(id);
      expect(result.transitions).toEqual([
        expect.objectContaining({ from: "awaiting_payment", to: "paid", txid: good.txid }),
      ]);
      expect(await row(id)).toMatchObject({
        status: "paid",
        coinOutpoint: `${good.txid}:0`,
        paidAmount: BigInt(100_050),
        paidAt: good.createdAt,
        vtxoExpiresAt: good.expiresAt,
        txids: JSON.stringify([good.txid]),
        extraCoins: listed ? JSON.stringify([{ outpoint: `${bad.txid}:0`, value }]) : null,
        flags,
      });
      const events = await db.webhookEvent.findMany({ where: { paymentId: id } });
      expect(events.map((e) => e.type)).toEqual(["payment.paid"]);
    });

    it("counts the buyer's coin when the recorded short one was refunded before this run", async () => {
      const f = fixture("open.refund");
      const id = await fromFixture(f, "awaiting_payment");
      onChain(f);
      const good = coin(f.coin.script, f.params.amount);
      const result = await sync.syncPayment(id);
      expect(result.transitions).toEqual([
        expect.objectContaining({ from: "awaiting_payment", to: "paid", txid: good.txid }),
      ]);
      expect(await row(id)).toMatchObject({ status: "paid", coinOutpoint: `${good.txid}:0` });
    });

    it("lets one of two runs that see different candidates win", async () => {
      const { id, openScript } = await registered();
      const short = coin(openScript, 99_500);
      await sync.syncPayment(id);
      const stale = (await sync.loadRows([id]))[0];
      const x = coin(openScript, 100_000);
      await sync.syncPayment(id);
      chain.coins = [short];
      coin(openScript, 100_000); // the stale run sees another coin only
      const result = await sync.syncRows([stale], new Date());
      expect(result).toMatchObject({ transitions: [], pending: [], skipped: [] });
      expect(await row(id)).toMatchObject({ status: "paid", coinOutpoint: `${x.txid}:0` });
      expect(await db.webhookEvent.count({ where: { paymentId: id } })).toBe(1);
    });

    it("waits while the recorded coin's renewal is not resolved", async () => {
      const { id, openScript } = await registered();
      const C = "e7".repeat(32);
      const old = coin(openScript, 100_000, { expiresAt: new Date(Date.now() + 60 * MINUTE) });
      await sync.syncPayment(id);
      old.isSpent = true;
      old.settledBy = C;
      const good = coin(openScript, 100_000);
      expect((await sync.syncPayment(id)).transitions).toEqual([]);
      expect((await row(id)).coinOutpoint).toBe(`${old.txid}:0`);
      // The renewal shows up: it is the payment's coin, the other one an extra coin.
      const renewed = coin(openScript, 100_000, { commitmentTxIds: [C] });
      await sync.syncPayment(id);
      expect(await row(id)).toMatchObject({
        status: "paid",
        coinOutpoint: `${renewed.txid}:0`,
        extraCoins: JSON.stringify([{ outpoint: `${good.txid}:0`, value: 100_000 }]),
      });
    });

    it("never takes a coin that is already spent", async () => {
      const { id, openScript } = await registered();
      const old = coin(openScript, 100_000, {
        expiresAt: new Date(Date.now() + 60 * MINUTE),
        createdAt: new Date(Date.now() - 5 * MINUTE),
      });
      coin(openScript, 100_000, {
        isSpent: true,
        spentBy: "aa".repeat(32),
        arkTxId: "bb".repeat(32),
      });
      expect((await sync.syncPayment(id)).transitions).toEqual([]);
      expect(await row(id)).toMatchObject({
        status: "awaiting_payment",
        coinOutpoint: `${old.txid}:0`,
      });
    });

    it("dates a coin that was itself renewed by the coin the buyer sent", async () => {
      const { id, openScript } = await registered("expired", {
        expiresAt: new Date(Date.now() - 60 * MINUTE),
      });
      const C = "e8".repeat(32);
      coin(openScript, 99_500, { createdAt: new Date(Date.now() - 62 * MINUTE) });
      const sent = coin(openScript, 100_000, {
        createdAt: new Date(Date.now() - 61 * MINUTE),
        isSpent: true,
        settledBy: C,
      });
      const renewed = coin(openScript, 100_000, { commitmentTxIds: [C], createdAt: new Date() });
      await sync.syncPayment(id);
      expect(await row(id)).toMatchObject({
        status: "paid",
        coinOutpoint: `${renewed.txid}:0`,
        paidAt: sent.createdAt,
        txids: JSON.stringify([sent.txid]),
        flags: "extra_coin,underpaid",
      });
    });
  });

  it("is not late when the first sync already sees the renewal of a coin that arrived in time", async () => {
    const { id, openScript } = await registered("expired", {
      expiresAt: new Date(Date.now() - 60 * MINUTE),
    });
    const C = "e9".repeat(32);
    const sent = coin(openScript, 100_000, {
      createdAt: new Date(Date.now() - 61 * MINUTE),
      expiresAt: new Date(Date.now() + 60 * MINUTE),
      isSpent: true,
      settledBy: C,
    });
    const renewed = coin(openScript, 100_000, { commitmentTxIds: [C], createdAt: new Date() });
    await sync.syncPayment(id);
    const stored = await row(id);
    expect(stored).toMatchObject({
      status: "paid",
      paidAt: sent.createdAt,
      coinOutpoint: `${renewed.txid}:0`,
      extraCoins: null,
    });
    expect(stored.flags ?? "").not.toContain("late");
  });

  it("is paid with the whole amount, recording what was received", async () => {
    const { id, openScript } = await registered();
    const funded = coin(openScript, 100_000);
    const result = await sync.syncPayment(id);
    expect(result.transitions).toEqual([
      expect.objectContaining({ paymentId: id, from: "awaiting_payment", to: "paid" }),
    ]);
    expect(await row(id)).toMatchObject({
      status: "paid",
      paidAmount: BigInt(100_000),
      flags: null,
      paidAt: funded.createdAt,
      vtxoExpiresAt: funded.expiresAt,
      coinOutpoint: `${funded.txid}:0`,
      txids: JSON.stringify([funded.txid]),
    });
  });

  it("is paid when overpaid, recording the whole value", async () => {
    const { id, openScript } = await registered();
    coin(openScript, 150_000);
    await sync.syncPayment(id);
    expect(await row(id)).toMatchObject({ status: "paid", paidAmount: BigInt(150_000) });
  });

  it("judges each coin of a split payment on its own: two halves stay unpaid", async () => {
    const { id, openScript } = await registered();
    const a = coin(openScript, 50_000);
    const b = coin(openScript, 50_000);
    const result = await sync.syncPayment(id);
    expect(result.transitions).toEqual([]);
    expect(result.pending.map((p) => p.coin).sort()).toEqual([`${a.txid}:0`, `${b.txid}:0`].sort());
    expect((await row(id)).status).toBe("awaiting_payment");
  });

  it("takes the first funded coin when there are several", async () => {
    const { id, openScript } = await registered();
    coin(openScript, 100_000, { createdAt: new Date(Date.now() - 2 * MINUTE) });
    const first = coin(openScript, 100_000, { createdAt: new Date(Date.now() - 3 * MINUTE) });
    await sync.syncPayment(id);
    expect((await row(id)).coinOutpoint).toBe(`${first.txid}:0`);
  });

  it("ignores coins at other scripts and invalid values", async () => {
    const { id, openScript } = await registered();
    coin("5120" + "77".repeat(32), 200_000);
    coin(openScript, 100_000.5);
    coin(openScript, -1);
    await sync.syncPayment(id);
    expect((await row(id)).status).toBe("awaiting_payment");
  });

  it("moves a late payment from expired to paid (Review Focus 3)", async () => {
    const { id, openScript } = await registered("expired", {
      expiresAt: new Date(Date.now() - 60 * MINUTE),
    });
    coin(openScript, 100_000);
    const result = await sync.syncPayment(id);
    expect(result.transitions).toEqual([expect.objectContaining({ from: "expired", to: "paid" })]);
    expect((await row(id)).status).toBe("paid");
  });

  it.each(["awaiting_payment", "expired"] as const)(
    "flags a payment paid after its deadline as late, in the payment.paid event too (from %s)",
    async (status) => {
      const { id, openScript } = await registered(status, {
        expiresAt: new Date(Date.now() - 60 * MINUTE),
      });
      coin(openScript, 100_000, { createdAt: new Date(Date.now() - 59 * MINUTE) });
      await sync.syncPayment(id);
      expect(await row(id)).toMatchObject({ status: "paid", flags: "late" });
      expect((await queries.getPaymentForMerchant(merchantPubkey, id))?.flags).toEqual(["late"]);
      const [event] = await db.webhookEvent.findMany({ where: { paymentId: id } });
      expect(event.type).toBe("payment.paid");
      expect(JSON.parse(event.payload!).data.flags).toEqual(["late"]);
    }
  );

  it("is not late when the coin arrived in time and was only seen after the deadline", async () => {
    const { id, openScript } = await registered("expired", {
      expiresAt: new Date(Date.now() - 60 * MINUTE),
    });
    coin(openScript, 100_000, { createdAt: new Date(Date.now() - 61 * MINUTE) });
    await sync.syncPayment(id);
    expect(await row(id)).toMatchObject({ status: "paid", flags: null });
  });

  it("judges lateness on the coin the buyer sent, not on its renewal", async () => {
    for (const [arrivedAgo, flags] of [
      [61, "coin_at_risk"],
      [59, "coin_at_risk,late"],
    ] as const) {
      chain.coins = [];
      const C = `${arrivedAgo}`.padStart(64, "f");
      const { id, openScript } = await registered("expired", {
        expiresAt: new Date(Date.now() - 60 * MINUTE),
      });
      const c = coin(openScript, 100_000, {
        createdAt: new Date(Date.now() - arrivedAgo * MINUTE),
        expiresAt: new Date(Date.now() + 2 * 60 * MINUTE),
      });
      await sync.syncPayment(id);
      c.isSpent = true;
      c.settledBy = C;
      coin(openScript, 100_000, { commitmentTxIds: [C], createdAt: new Date() });
      await sync.syncPayment(id);
      const stored = await row(id);
      expect(stored.status).toBe("paid");
      expect(stored.flags!.split(",").filter((f) => f !== "renew_overdue")).toEqual(
        flags.split(",")
      );
    }
  });

  describe("a full coin the payment cannot count on is recorded, not paid", () => {
    const HOUR = 60 * MINUTE;
    const ASSETS = [{ assetId: "ab".repeat(34), amount: BigInt(7) }];

    it.each<[string, Partial<FakeCoin>, string]>([
      ["carries an asset", { assets: ASSETS }, "carries_asset"],
      ["is swept", { isSwept: true }, "coin_at_risk,swept"],
      ["is unrolled", { isUnrolled: true }, "unrolled"],
      ["is past its expiry", { expiresAt: new Date(Date.now() - HOUR) }, "coin_at_risk"],
      ["expires within 12 h", { expiresAt: new Date(Date.now() + 11 * HOUR) }, "coin_at_risk"],
      ["has no known expiry", { expiresAt: undefined }, "coin_at_risk"],
    ])("%s", async (_label, extra, flags) => {
      const { id, openScript } = await registered();
      const c = coin(openScript, 100_000, extra);
      for (let run = 0; run < 2; run++) {
        expect((await sync.syncPayment(id)).transitions).toEqual([]);
        const stored = await row(id);
        expect(stored).toMatchObject({
          status: "awaiting_payment",
          paidAt: null,
          paidAmount: BigInt(100_000),
          coinOutpoint: `${c.txid}:0`,
          extraCoins: null,
        });
        const stable = stored.flags!.split(",").filter((f) => f !== "renew_overdue");
        expect(stable.join(",")).toBe(flags);
      }
      expect(await db.webhookEvent.count({ where: { paymentId: id } })).toBe(0);
    });

    it("is paid with more than 12 h left", async () => {
      const { id, openScript } = await registered();
      coin(openScript, 100_000, { expiresAt: new Date(Date.now() + 13 * HOUR) });
      await sync.syncPayment(id);
      expect(await row(id)).toMatchObject({ status: "paid", flags: null });
    });

    it("becomes paid once the coin close to expiry is renewed", async () => {
      const { id, openScript } = await registered();
      const C = "e1".repeat(32);
      const c = coin(openScript, 100_000, { expiresAt: new Date(Date.now() + 2 * HOUR) });
      const first = await sync.syncPayment(id);
      expect(first.pending).toEqual([{ paymentId: id, action: "renew", coin: `${c.txid}:0` }]);

      c.isSpent = true;
      c.settledBy = C;
      const renewed = coin(openScript, 100_000, { commitmentTxIds: [C], createdAt: new Date() });
      const second = await sync.syncPayment(id);
      expect(second.transitions).toEqual([
        expect.objectContaining({ from: "awaiting_payment", to: "paid", txid: c.txid }),
      ]);
      expect(await row(id)).toMatchObject({
        status: "paid",
        paidAt: c.createdAt,
        paidAmount: BigInt(100_000),
        coinOutpoint: `${renewed.txid}:0`,
        txids: JSON.stringify([c.txid]),
      });
      const events = await db.webhookEvent.findMany({ where: { paymentId: id } });
      expect(events.map((e) => e.type)).toEqual(["payment.paid"]);
    });

    it("does not become paid by a renewal while it carries an asset or is underpaid", async () => {
      for (const [value, assets] of [
        [100_000, ASSETS],
        [99_500, undefined],
      ] as const) {
        const C = `${value}`.padStart(64, "e");
        const { id, openScript } = await registered();
        const old = coin(openScript, value, { assets, isSpent: true, settledBy: C });
        coin(openScript, value, { assets, commitmentTxIds: [C] });
        const result = await sync.syncPayment(id);
        expect(result.transitions).toEqual([]);
        expect(await row(id)).toMatchObject({ status: "awaiting_payment", paidAt: null });
        chain.coins = [];
        await db.payment.delete({ where: { id } });
        expect(old.value).toBe(value);
      }
    });

    it("takes a sound full coin seen in the same run over an older one it cannot count on", async () => {
      const { id, openScript } = await registered();
      const bad = coin(openScript, 100_000, {
        assets: ASSETS,
        createdAt: new Date(Date.now() - 5 * MINUTE),
      });
      const good = coin(openScript, 100_000);
      await sync.syncPayment(id);
      expect(await row(id)).toMatchObject({
        status: "paid",
        coinOutpoint: `${good.txid}:0`,
        extraCoins: JSON.stringify([{ outpoint: `${bad.txid}:0`, value: 100_000 }]),
        flags: "carries_asset,extra_coin",
      });
    });

    it("lists no spend the app cannot submit: coins with an asset, swept or expired", async () => {
      const now = new Date();
      const { id, openScript } = await registered("awaiting_payment", {
        claimAt: new Date(now.getTime() - MINUTE),
      });
      coin(openScript, 100_000, { assets: ASSETS }); // the payment's own
      coin(openScript, 100_000, { assets: ASSETS }); // extra coins
      coin(openScript, 100_000, { isSwept: true });
      coin(openScript, 330, { assets: ASSETS }); // a bounce candidate
      const result = await sync.syncPayment(id, now);
      expect(result.pending).toEqual([]);
      expect((await row(id)).flags).toBe("carries_asset,extra_coin,swept,unspendable");
    });

    it("lists no fallback for a disputed coin with an asset, and flags it", async () => {
      const now = new Date();
      const { id, disputeScript } = await registered("disputed", {
        arbitrateBy: new Date(now.getTime() - MINUTE),
      });
      const c = coin(disputeScript, 100_000, { assets: ASSETS });
      await db.payment.update({ where: { id }, data: { coinOutpoint: `${c.txid}:0` } });
      expect((await sync.syncPayment(id, now)).pending).toEqual([]);
      expect(await row(id)).toMatchObject({ status: "disputed", flags: "carries_asset" });
    });
  });

  it("does nothing for a payment without a contract", async () => {
    const { id } = await registered("created", { contractAddress: null, contractParams: null });
    expect(await sync.syncPayment(id)).toMatchObject({ transitions: [], pending: [], skipped: [] });
    expect(chain.getVtxosCalls).toEqual([]);
  });

  it("makes one transition when two syncs race (Review Focus 5)", async () => {
    const { id, openScript } = await registered();
    coin(openScript, 100_000);
    const [a, b] = await Promise.all([sync.syncPayment(id), sync.syncPayment(id)]);
    expect([...a.transitions, ...b.transitions]).toHaveLength(1);
    expect(JSON.parse((await row(id)).txids!)).toHaveLength(1);
  });
});

describe("syncPayment: the funded coin", () => {
  it("records the coin's expiry and flags a swept coin", async () => {
    const { id, openScript } = await registered();
    const c = coin(openScript, 100_000);
    await sync.syncPayment(id);
    const later = new Date(Date.now() + 10 * 24 * 60 * MINUTE);
    c.expiresAt = later;
    c.isSwept = true;
    const result = await sync.syncPayment(id);
    expect(result.transitions).toEqual([]);
    expect(await row(id)).toMatchObject({ status: "paid", vtxoExpiresAt: later, flags: "swept" });
  });

  it("never queues a bounce for the payment's own coin, even out of the funded band", async () => {
    const { id, openScript } = await registered("paid");
    // Fee-paying renewals took the paid coin below amount − 4·maxRenewFee: the contract would
    // now let anyone bounce it, the watcher must not ask for it (R-P2-27).
    const shrunk = coin(openScript, 100_000 - 801);
    await db.payment.update({ where: { id }, data: { coinOutpoint: `${shrunk.txid}:0` } });
    const result = await sync.syncPayment(id);
    expect(result.pending.filter((p) => p.action === "bounce")).toEqual([]);
    expect(await row(id)).toMatchObject({ status: "paid", extraCoins: null });
  });

  it("lists no spend of an unrolled coin (isCoinSpent), its own or another", async () => {
    const { id, openScript } = await registered("paid", { claimAt: new Date(Date.now() - MINUTE) });
    const own = coin(openScript, 100_000, { isUnrolled: true });
    coin(openScript, 100_000, { isUnrolled: true });
    await db.payment.update({ where: { id }, data: { coinOutpoint: `${own.txid}:0` } });
    const result = await sync.syncPayment(id);
    expect(result.pending).toEqual([]);
    expect(await row(id)).toMatchObject({ status: "paid", extraCoins: null });
  });

  describe("a coin put on-chain (unrolled) is flagged, and nothing is tried on it", () => {
    const past = { claimAt: new Date(Date.now() - 2 * MINUTE) };
    /** Two runs: the second must find nothing new to do. */
    const twice = async (id: string) => {
      for (let run = 0; run < 2; run++) {
        const result = await sync.syncPayment(id);
        expect(result).toMatchObject({ transitions: [], pending: [], skipped: [], troubled: [] });
      }
      expect(await db.webhookEvent.count({ where: { paymentId: id } })).toBe(0);
    };

    it("the coin of a paid payment, in its renewal window and after T", async () => {
      const { id, openScript } = await registered("paid", past);
      const own = coin(openScript, 100_000, {
        isUnrolled: true,
        expiresAt: new Date(Date.now() + 60 * MINUTE),
      });
      await db.payment.update({
        where: { id },
        data: { coinOutpoint: `${own.txid}:0`, coinDueAt: new Date() },
      });
      await twice(id);
      // Off the renewal job's list too (coinDueAt).
      expect(await row(id)).toMatchObject({ status: "paid", flags: "unrolled", coinDueAt: null });
    });

    it("the coin of a disputed payment, after T2", async () => {
      const { id, disputeScript } = await registered("disputed", {
        ...past,
        arbitrateBy: new Date(Date.now() - MINUTE),
      });
      const own = coin(disputeScript, 100_000, { isUnrolled: true });
      await db.payment.update({ where: { id }, data: { coinOutpoint: `${own.txid}:0` } });
      await twice(id);
      expect(await row(id)).toMatchObject({ status: "disputed", flags: "unrolled" });
    });

    it("an extra coin: no longer listed, while the payment's own is still claimed", async () => {
      const { id, openScript } = await registered("paid", past);
      const own = coin(openScript, 100_000);
      const extra = coin(openScript, 100_000);
      await db.payment.update({ where: { id }, data: { coinOutpoint: `${own.txid}:0` } });
      await sync.syncPayment(id);
      expect(await row(id)).toMatchObject({
        flags: "extra_coin",
        extraCoins: JSON.stringify([{ outpoint: `${extra.txid}:0`, value: 100_000 }]),
      });
      extra.isUnrolled = true;
      const { pending } = await sync.syncPayment(id);
      expect(pending).toEqual([{ paymentId: id, action: "claim", coin: `${own.txid}:0` }]);
      expect(await row(id)).toMatchObject({ flags: "extra_coin,unrolled", extraCoins: null });
    });

    it("first seen after its renewal, with the old one unrolled since: the renewed coin is paid", async () => {
      const { id, openScript } = await registered();
      const C = "f8".repeat(32);
      const old = coin(openScript, 100_000, { isUnrolled: true, settledBy: C });
      const renewed = coin(openScript, 100_000, { commitmentTxIds: [C], createdAt: new Date() });
      const result = await sync.syncPayment(id);
      expect(result.transitions).toEqual([expect.objectContaining({ to: "paid", txid: old.txid })]);
      expect(await row(id)).toMatchObject({
        status: "paid",
        coinOutpoint: `${renewed.txid}:0`,
        flags: null,
      });
    });

    it("not a stranger's dust, nor an old coin unrolled after its renewal", async () => {
      const { id, openScript } = await registered("paid");
      const C = "f7".repeat(32);
      coin(openScript, 500, { isUnrolled: true });
      const old = coin(openScript, 100_000, { isUnrolled: true, settledBy: C });
      const renewed = coin(openScript, 100_000, { commitmentTxIds: [C] });
      await db.payment.update({ where: { id }, data: { coinOutpoint: `${old.txid}:0` } });
      await sync.syncPayment(id);
      expect(await row(id)).toMatchObject({ coinOutpoint: `${renewed.txid}:0`, flags: null });
    });
  });

  it("follows a renewal: same status, the new coin and its expiry, the stale release dropped", async () => {
    const renew = fixture<{
      params: PaymentParams;
      operator: DeriveOperator;
      vtxos: (WatchedCoin & { createdAt: string; expiresAt: string })[];
    }>("open.renew");
    const [before, after] = renew.vtxos;
    const id = paymentId();
    await db.payment.create({
      data: {
        id,
        merchantPubkey,
        nonce: "00".repeat(32),
        amount: renew.params.amount,
        fee: renew.params.fee,
        feeBps: 100,
        description: "renew",
        successUrl: "https://shop.example/ok",
        cancelUrl: "https://shop.example/cancel",
        status: "paid",
        ...readContractArtifacts(),
        contractAddress: addressOf(before.script, renew.operator),
        contractParams: JSON.stringify(renew.params),
        disputeScript: "5120" + "44".repeat(32),
        contractLeaves: JSON.stringify({ open: {}, disputed: {} }),
        expiresAt: new Date(Date.now() - 60 * MINUTE),
        paidAmount: BigInt(before.value),
        coinOutpoint: `${before.txid}:${before.vout}`,
        txids: JSON.stringify([before.txid]),
        // Signed by the buyer over the old coin: the renewed coin needs a new signature.
        buyerReleasePsbt: JSON.stringify({ psbt: "cHNidP8=", checkpoints: ["cHNidP8="] }),
      },
    });
    for (const c of renew.vtxos) {
      chain.coins.push({
        ...c,
        createdAt: new Date(c.createdAt),
        expiresAt: new Date(c.expiresAt),
        status: { confirmed: true },
      });
    }
    const now = new Date();
    const result = await sync.syncPayment(id, now);
    expect(result.transitions).toEqual([]);
    expect(await row(id)).toMatchObject({
      status: "paid",
      coinOutpoint: `${after.txid}:${after.vout}`,
      vtxoExpiresAt: new Date(after.expiresAt),
      lastRenewedAt: now,
      paidAmount: BigInt(before.value),
      buyerReleasePsbt: null,
    });
  });
});

describe("syncPayment: spends of real fixtures", () => {
  it.each([
    ["open.release", "released"],
    ["open.claim", "released"],
    ["open.claim-overpaid", "released"],
    ["open.refund", "refunded"],
  ])("%s moves paid → %s and records the transaction", async (name, to) => {
    const f = fixture(name);
    const id = await fromFixture(f, "paid");
    onChain(f);
    const now = new Date();
    const result = await sync.syncPayment(id, now);
    expect(result.transitions).toEqual([
      { paymentId: id, from: "paid", to, at: now, txid: f.txid, spend: f.function },
    ]);
    expect(await row(id)).toMatchObject({
      status: to,
      settledAt: now,
      txids: JSON.stringify([f.coin.txid, f.txid]),
    });
  });

  it("follows a dispute and the arbitration of the disputed coin in one sync", async () => {
    const dispute = fixture("open.dispute");
    const arbitrate = fixture("disputed.arbitrate");
    // Same payment: the dispute created the coin the arbitration spent.
    expect(arbitrate.coin.txid).toBe(dispute.txid);
    const id = await fromFixture(dispute, "paid");
    const stored = await row(id);
    const leaves = JSON.parse(stored.contractLeaves!);
    leaves.disputed.arbitrate = arbitrate.leaf;
    await db.payment.update({
      where: { id },
      data: {
        contractLeaves: JSON.stringify(leaves),
        buyerReleasePsbt: JSON.stringify({ psbt: "cHNidP8=", checkpoints: ["cHNidP8="] }),
      },
    });
    onChain(dispute);
    onChain(arbitrate);

    const result = await sync.syncPayment(id);
    expect(result.transitions.map((t) => `${t.from}→${t.to}`)).toEqual([
      "paid→disputed",
      "disputed→resolved",
    ]);
    expect(await row(id)).toMatchObject({
      status: "resolved",
      verdict: "arbitrate",
      coinOutpoint: `${dispute.txid}:0`,
      buyerReleasePsbt: null,
      txids: JSON.stringify([dispute.coin.txid, dispute.txid, arbitrate.txid]),
    });
  });

  it("moves disputed → resolved on a fallback", async () => {
    const f = fixture("disputed.fallback");
    const id = await fromFixture(f, "disputed");
    onChain(f);
    await sync.syncPayment(id);
    expect(await row(id)).toMatchObject({ status: "resolved", verdict: "fallback" });
  });

  it("moves disputed → refunded when the merchant concedes with a refund, without a verdict", async () => {
    const f = fixture("disputed.refund");
    const id = await fromFixture(f, "disputed");
    onChain(f);
    const now = new Date();
    const result = await sync.syncPayment(id, now);
    expect(result.transitions).toEqual([
      { paymentId: id, from: "disputed", to: "refunded", at: now, txid: f.txid, spend: "refund" },
    ]);
    expect(await row(id)).toMatchObject({
      status: "refunded",
      verdict: null,
      settledAt: now,
      txids: JSON.stringify([f.coin.txid, f.txid]),
    });
    const events = await db.webhookEvent.findMany({ where: { paymentId: id } });
    expect(events.map((e) => e.type)).toEqual(["payment.refunded"]);
  });

  it("leaves the status when the spend cannot be classified", async () => {
    const f = fixture("open.claim");
    const id = await fromFixture(f, "paid");
    onChain(f);
    chain.txs.clear(); // the indexer does not return the transaction
    const result = await sync.syncPayment(id);
    expect(result.transitions).toEqual([]);
    // Not returned yet is indexer lag, not an unclassified spend.
    expect(await row(id)).toMatchObject({ status: "paid", flags: null });
  });

  it("flags a spend that does not classify, and keeps the status", async () => {
    const f = fixture("open.claim");
    const id = await fromFixture(f, "paid");
    const leaves = JSON.parse((await row(id)).contractLeaves!);
    leaves.open.claim = "51";
    await db.payment.update({ where: { id }, data: { contractLeaves: JSON.stringify(leaves) } });
    onChain(f);
    const result = await sync.syncPayment(id);
    expect(result.transitions).toEqual([]);
    expect(await row(id)).toMatchObject({ status: "paid", flags: "unclassified" });
  });

  it("moves paid → refunded, flagged, when the paid coin is bounced anyway (R-P2-27)", async () => {
    const f = fixture("open.bounce");
    const id = await fromFixture(f, "paid");
    onChain(f);
    const result = await sync.syncPayment(id);
    expect(result.transitions).toEqual([
      expect.objectContaining({ from: "paid", to: "refunded", spend: "bounce", txid: f.txid }),
    ]);
    expect(await row(id)).toMatchObject({ status: "refunded", flags: "bounced" });
  });

  it.each([
    ["open.refund", "refunded"],
    // A real claim of a coin 10 sats short of the amount: an underpaid payment claimed after T.
    ["open.claim-short", "released"],
  ])("moves an unpaid payment whose coin is spent by %s to %s", async (name, to) => {
    const f = fixture(name);
    const id = await fromFixture(f, "awaiting_payment");
    onChain(f);
    const result = await sync.syncPayment(id);
    expect(result.transitions).toEqual([
      expect.objectContaining({ from: "awaiting_payment", to, spend: f.function }),
    ]);
    expect((await row(id)).status).toBe(to);
  });

  it.each(["awaiting_payment", "expired"] as const)(
    "follows the dispute of an %s payment's underpaid coin, then lists its fallback",
    async (status) => {
      const f = fixture("open.dispute");
      const id = await fromFixture(f, status);
      const now = new Date();
      await db.payment.update({
        where: { id },
        data: {
          flags: "underpaid",
          claimAt: new Date(now.getTime() - 2 * MINUTE),
          arbitrateBy: new Date(now.getTime() + MINUTE),
        },
      });
      onChain(f);
      const disputed = coin(f.outputs[0].script, f.outputs[0].amount, { txid: f.txid });
      const result = await sync.syncPayment(id, now);
      expect(result.transitions).toEqual([
        expect.objectContaining({ from: status, to: "disputed", spend: "dispute" }),
      ]);
      expect(result.pending).toEqual([]);
      expect(await row(id)).toMatchObject({
        status: "disputed",
        coinOutpoint: `${disputed.txid}:0`,
        flags: "underpaid",
        settledAt: null,
      });
      const events = await db.webhookEvent.findMany({ where: { paymentId: id } });
      expect(events.map((e) => e.type)).toEqual(["payment.disputed"]);

      const later = new Date(now.getTime() + 2 * MINUTE);
      expect((await sync.syncPayment(id, later)).pending).toEqual([
        { paymentId: id, action: "fallback", coin: `${disputed.txid}:0` },
      ]);
    }
  );

  it("flags a payment without stored watch data and never derives it", async () => {
    const { id } = await registered("awaiting_payment", {
      disputeScript: null,
      contractLeaves: null,
    });
    expect(await sync.syncPayment(id)).toMatchObject({ transitions: [], pending: [], skipped: [] });
    expect(chain.getVtxosCalls).toEqual([]);
    expect((await row(id)).flags).toBe("no_watch_data");
  });
});

describe("syncPayment: extra coins (R-P2-27)", () => {
  it("watches other funded coins: claim and renew queued, flagged, shown to the merchant", async () => {
    const now = new Date();
    const { id, openScript } = await registered("awaiting_payment", {
      claimAt: new Date(now.getTime() - MINUTE),
    });
    const first = coin(openScript, 100_000, { createdAt: new Date(now.getTime() - 3 * MINUTE) });
    const extra = coin(openScript, 120_000, {
      expiresAt: new Date(now.getTime() + 18 * 60 * MINUTE),
    });
    const unfunded = coin(openScript, 1_000);

    const result = await sync.syncPayment(id, now);
    expect(result.transitions.map((t) => t.to)).toEqual(["paid"]);
    expect(result.pending).toEqual(
      expect.arrayContaining([
        { paymentId: id, action: "claim", coin: `${first.txid}:0` },
        { paymentId: id, action: "claim", coin: `${extra.txid}:0` },
        { paymentId: id, action: "renew", coin: `${extra.txid}:0` },
        { paymentId: id, action: "bounce", coin: `${unfunded.txid}:0` },
      ])
    );
    expect(result.pending).toHaveLength(4);
    expect(await row(id)).toMatchObject({
      status: "paid",
      coinOutpoint: `${first.txid}:0`,
      flags: "extra_coin",
    });
    expect(await queries.getPaymentForMerchant(merchantPubkey, id)).toMatchObject({
      paidAmount: 100_000,
      flags: ["extra_coin"],
      extraCoins: [{ outpoint: `${extra.txid}:0`, value: 120_000 }],
    });
  });

  it("does not move the status when an extra coin is spent", async () => {
    const { id, openScript } = await registered();
    coin(openScript, 100_000, { createdAt: new Date(Date.now() - 3 * MINUTE) });
    const extra = coin(openScript, 100_000);
    await sync.syncPayment(id);
    expect((await row(id)).extraCoins).not.toBeNull();
    // The merchant refunds the extra coin: an Arkade transaction the watcher does not follow.
    extra.isSpent = true;
    extra.spentBy = "cd".repeat(32);
    extra.arkTxId = "ef".repeat(32);
    chain.txs.set(extra.arkTxId, fixture("open.refund").psbt);
    const result = await sync.syncPayment(id);
    expect(result.transitions).toEqual([]);
    expect(await row(id)).toMatchObject({ status: "paid", extraCoins: null });
  });

  it("keeps watching extra coins after the payment settled", async () => {
    const now = new Date();
    const extraRef = `${"bb".repeat(32)}:0`;
    const settled = await registered("released", {
      coinOutpoint: `${"aa".repeat(32)}:0`,
      extraCoins: JSON.stringify([{ outpoint: extraRef, value: 100_000 }]),
    });
    const extra = coin(settled.openScript, 100_000, {
      txid: "bb".repeat(32),
      expiresAt: new Date(now.getTime() + 18 * 60 * MINUTE),
    });
    const report = await tick.runTick(now);
    expect(report.pending).toContainEqual({
      paymentId: settled.id,
      action: "renew",
      coin: `${extra.txid}:0`,
    });
    expect(await row(settled.id)).toMatchObject({ status: "released", flags: "extra_coin" });

    // Once the extra coin is gone, the settled payment leaves the watch list.
    chain.coins = [];
    await tick.runTick(now);
    expect((await row(settled.id)).extraCoins).toBeNull();
  });
});

describe("syncPayment: a second coin the buyer also disputed", () => {
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  const refOf = (c: { txid: string; vout: number }) => `${c.txid}:${c.vout}`;
  const spend = (paymentId: string, action: string, c: FakeCoin) => ({
    paymentId,
    action,
    coin: refOf(c),
  });
  const inWindow = () => new Date(Date.now() + 18 * HOUR);
  const before = {
    claimAt: new Date(Date.now() + DAY),
    arbitrateBy: new Date(Date.now() + 4 * DAY),
  };
  const afterT = { ...before, claimAt: new Date(Date.now() - MINUTE) };
  const afterT2 = {
    claimAt: new Date(Date.now() - DAY),
    arbitrateBy: new Date(Date.now() - MINUTE),
  };
  const remembered = async (id: string) => {
    const { disputedExtras } = await row(id);
    return disputedExtras === null ? null : (JSON.parse(disputedExtras) as string[]);
  };
  /** `c` was spent by an Arkade transaction (a fallback, a verdict, a refund). */
  const spendIt = (c: FakeCoin) =>
    Object.assign(c, { isSpent: true, spentBy: "cd".repeat(32), arkTxId: "ef".repeat(32) });
  let commitments = 0;
  const renewIt = (c: FakeCoin, extra: Partial<FakeCoin> = {}) => {
    const commitment = (0xd000 + ++commitments).toString(16).padStart(64, "0");
    Object.assign(c, { isSpent: true, settledBy: commitment });
    return () => coin(c.script, c.value, { commitmentTxIds: [commitment], ...extra });
  };
  /** Both coins disputed. */
  const both = async (dates: Record<string, unknown>, expiresAt = inWindow()) => {
    const { id, disputeScript } = await registered("disputed", dates);
    const own = coin(disputeScript, 100_000, { expiresAt });
    const other = coin(disputeScript, 100_000, { expiresAt });
    await db.payment.update({ where: { id }, data: { coinOutpoint: refOf(own) } });
    return { id, own, other };
  };
  /** Settled, with one disputed coin left. */
  const settled = async (
    status: "released" | "refunded" | "resolved",
    dates: Record<string, unknown> = before,
    extra: Partial<FakeCoin> = {}
  ) => {
    const { id, disputeScript, openScript } = await registered("released", {
      ...dates,
      status,
      disputedExtras: "[]",
    });
    const own = spendIt(coin(status === "resolved" ? disputeScript : openScript, 100_000));
    await db.payment.update({ where: { id }, data: { coinOutpoint: refOf(own) } });
    const other = coin(disputeScript, 100_000, { expiresAt: inWindow(), ...extra });
    return { id, own, other, disputeScript };
  };
  const listed = async () => ({
    tick: (await lists.watchPage(new Date())).items.map((i) => i.id),
    renewal: (await lists.renewalPage(new Date())).items.map((i) => i.id),
  });

  it("renews both disputed coins in their window, and sends both back after T2", async () => {
    const early = await both(before);
    const first = await sync.syncPayment(early.id);
    expect(first.pending).toEqual([
      spend(early.id, "renew", early.own),
      spend(early.id, "renew", early.other),
    ]);
    expect(await remembered(early.id)).toEqual([refOf(early.other)]);

    chain.coins = [];
    const late = await both(afterT2, new Date(Date.now() + 5 * DAY));
    expect((await sync.syncPayment(late.id)).pending).toEqual([
      spend(late.id, "fallback", late.own),
      spend(late.id, "fallback", late.other),
    ]);
  });

  it("records its window, without moving updatedAt (the admin's date of a dispute)", async () => {
    const { id, other } = await both(before, new Date(Date.now() + 6 * DAY));
    other.expiresAt = new Date(Date.now() + 3 * DAY);
    await db.payment.update({
      where: { id },
      data: { vtxoExpiresAt: (chain.coins[0] as FakeCoin).expiresAt },
    });
    const { updatedAt } = await row(id);
    await sync.syncPayment(id);
    expect(await row(id)).toMatchObject({
      updatedAt,
      coinDueAt: new Date(other.expiresAt.getTime() - DAY),
      extraCoins: null,
      flags: null,
    });
  });

  it("keeps it when only the extra coin is disputed: payment paid, then claimed", async () => {
    const f = fixture("open.claim");
    const id = await fromFixture(f, "paid");
    await db.payment.update({ where: { id }, data: afterT });
    const { disputeScript } = await row(id);
    onChain(f);
    const chained = chain.coins[0] as FakeCoin;
    const { isSpent, spentBy, arkTxId } = chained;
    Object.assign(chained, { isSpent: false, spentBy: undefined, arkTxId: undefined });
    chained.expiresAt = new Date(Date.now() + 5 * DAY);
    const other = coin(disputeScript!, f.params.amount, { expiresAt: inWindow() });

    const paid = await sync.syncPayment(id);
    expect(paid.transitions).toEqual([]);
    expect(paid.pending).toEqual([spend(id, "claim", chained), spend(id, "renew", other)]);
    expect(await row(id)).toMatchObject({ status: "paid", coinOutpoint: refOf(chained) });

    Object.assign(chained, { isSpent, spentBy, arkTxId });
    const claimed = await sync.syncPayment(id);
    expect(claimed.transitions.map((t) => t.to)).toEqual(["released"]);
    expect(claimed.pending).toEqual([spend(id, "renew", other)]);
    const after = await row(id);
    expect(after).toMatchObject({ status: "released", verdict: null, refundedAmount: null });
    expect(await remembered(id)).toEqual([refOf(other)]);
    expect(await listed()).toEqual({ tick: [id], renewal: [id] });

    // Its own end moves nothing of the payment, and tells the merchant's server nothing.
    spendIt(other);
    await db.payment.update({ where: { id }, data: { lastSyncedAt: null } });
    expect(await sync.syncPayment(id)).toMatchObject({ transitions: [], pending: [] });
    expect(await row(id)).toMatchObject({
      status: "released",
      verdict: null,
      refundedAmount: null,
      txids: after.txids,
      disputedExtras: null,
      coinDueAt: null,
    });
    const events = await db.webhookEvent.findMany({ where: { paymentId: id } });
    expect(events.map((e) => e.type)).toEqual(["payment.released"]);
    expect(await listed()).toEqual({ tick: [], renewal: [] });
  });

  it("is written with the transition that settles the payment", async () => {
    const f = fixture("disputed.fallback");
    const id = await fromFixture(f, "disputed");
    onChain(f);
    const other = coin(f.coin.script, f.params.amount);
    // The run dies right after it.
    const spy = vi.spyOn(db, "$executeRaw").mockRejectedValue(new Error("killed"));
    try {
      await sync.syncPayment(id);
    } finally {
      spy.mockRestore();
    }
    expect(await row(id)).toMatchObject({ status: "resolved", verdict: "fallback" });
    expect(await remembered(id)).toEqual([refOf(other)]);
  });

  it.each(["released", "refunded", "resolved"] as const)(
    "after the payment is %s: renewed, followed to its successor, sent back, then dropped",
    async (status) => {
      const { id, own, other } = await settled(status);
      const report = await renew.runRenewals(new Date());
      expect(report.pending).toEqual([spend(id, "renew", other)]);

      // Renewed, but the indexer does not show the new coin yet: the payment is not forgotten.
      const appear = renewIt(other);
      await sync.syncPayment(id);
      expect(await remembered(id)).toEqual([refOf(other)]);
      const next = appear();
      expect((await sync.syncPayment(id)).pending).toEqual([]);
      expect(await remembered(id)).toEqual([refOf(next)]);
      expect((await row(id)).coinDueAt).toEqual(new Date(next.expiresAt!.getTime() - DAY));

      await db.payment.update({ where: { id }, data: afterT2 });
      const tickReport = await tick.runTick(new Date());
      expect(tickReport.pending).toEqual([spend(id, "fallback", next)]);
      expect(tickReport.transitions).toEqual([]);
      expect(spendCalls).toEqual([[spend(id, "fallback", next)]]);

      spendIt(next);
      await tick.runTick(new Date());
      expect(await row(id)).toMatchObject({
        status,
        coinOutpoint: refOf(own),
        disputedExtras: null,
        coinDueAt: null,
      });
      expect(await db.webhookEvent.count({ where: { paymentId: id } })).toBe(0);
      expect(await listed()).toEqual({ tick: [], renewal: [] });
    }
  );

  it("follows an extra coin disputed after the payment settled, before its new coin is indexed", async () => {
    const f = fixture("open.dispute");
    const id = await fromFixture(f, "released");
    await db.payment.update({
      where: { id },
      data: {
        ...before,
        coinOutpoint: `${"aa".repeat(32)}:0`,
        extraCoins: JSON.stringify([{ outpoint: refOf(f.coin), value: f.coin.value }]),
      },
    });
    onChain(f);
    await sync.syncPayment(id);
    expect(await row(id)).toMatchObject({
      extraCoins: null,
      disputedExtras: JSON.stringify([`${f.txid}:0`]),
    });
    const { disputeScript } = await row(id);
    const c = coin(disputeScript!, f.coin.value, { txid: f.txid, expiresAt: inWindow() });
    expect((await sync.syncPayment(id)).pending).toEqual([spend(id, "renew", c)]);
  });

  it("ignores dust at the disputed script", async () => {
    const { id, other, disputeScript } = await settled("released", afterT2);
    chain.coins = chain.coins.filter((c) => c !== other);
    coin(disputeScript, PAYMENT_PARAMS.fee + 330, { expiresAt: inWindow() });
    coin(disputeScript, 99_199, { expiresAt: inWindow() }); // one sat below the funded band
    coin(disputeScript, 500, { isUnrolled: true });
    expect((await sync.syncPayment(id)).pending).toEqual([]);
    expect(await row(id)).toMatchObject({ disputedExtras: null, coinDueAt: null, flags: null });
  });

  it("renews one with an asset, but never sends it back: flagged", async () => {
    const { id, other } = await settled("released", afterT2, {
      assets: [{ assetId: "ab", amount: BigInt(1) }],
    } as Partial<FakeCoin>);
    expect((await sync.syncPayment(id)).pending).toEqual([spend(id, "renew", other)]);
    expect((await row(id)).flags).toBe("carries_asset");
    expect(await remembered(id)).toEqual([refOf(other)]);
  });

  it.each([
    ["swept", { isSwept: true }],
    ["unrolled", { isUnrolled: true }],
  ])("lets go of one %s: flagged, nothing listed", async (flag, state) => {
    const { id, other } = await settled("released", afterT2);
    await sync.syncPayment(id);
    expect(await remembered(id)).toEqual([refOf(other)]);
    Object.assign(other, state);
    expect((await sync.syncPayment(id)).pending).toEqual([]);
    expect(await row(id)).toMatchObject({ flags: flag, disputedExtras: null, coinDueAt: null });
  });

  it("the jobs renew and send back one they could not read", async () => {
    const { id, other } = await settled("released");
    await sync.syncPayment(id);
    const renewals = await renew.runRenewals(new Date(), { syncBudgetMs: 0 });
    expect(renewals.pending).toEqual([spend(id, "renew", other)]);

    await db.payment.update({ where: { id }, data: afterT2 });
    const report = await tick.runTick(new Date(), { syncBudgetMs: 0 });
    expect(report.pending).toEqual([spend(id, "fallback", other)]);
    expect(await remembered(id)).toEqual([refOf(other)]);
  });

  it("does not take one for gone when only a part of the coins can be read", async () => {
    const { id, other, disputeScript } = await settled("released");
    await sync.syncPayment(id);
    chain.failScripts.add(disputeScript);
    expect((await sync.syncPayment(id)).pending).toEqual([spend(id, "renew", other)]);
    chain.coins = [];
    await sync.syncPayment(id);
    expect(await remembered(id)).toEqual([refOf(other)]);
  });

  it("keeps the migration's mark until the coins are read, not only a part of them", async () => {
    const { id, other, disputeScript } = await settled("released");
    chain.failScripts.add(disputeScript);
    await sync.syncPayment(id);
    expect(await remembered(id)).toEqual([]);
    expect(await listed()).toMatchObject({ tick: [id] });
    chain.failScripts.clear();
    await sync.syncPayment(id);
    expect(await remembered(id)).toEqual([refOf(other)]);
  });

  it("marks a payment that settles on a partial read, so that it is read again", async () => {
    const f = fixture("disputed.fallback");
    const id = await fromFixture(f, "disputed");
    onChain(f);
    const other = coin(f.coin.script, f.params.amount);
    chain.failScripts.add(f.coin.script);
    await sync.syncPayment(id);
    expect((await row(id)).status).toBe("resolved");
    expect(await remembered(id)).toEqual([]);
    chain.failScripts.clear();
    await sync.syncPayment(id);
    expect(await remembered(id)).toEqual([refOf(other)]);
  });

  it.each(["released", "paid"] as const)(
    "an extra coin just disputed (payment %s): kept until its transaction is returned, then followed",
    async (status) => {
      const f = fixture("open.dispute");
      const id = await fromFixture(f, status);
      const own =
        status === "paid" ? refOf(coin(f.coin.script, f.params.amount)) : `${"aa".repeat(32)}:0`;
      const extraCoins = JSON.stringify([{ outpoint: refOf(f.coin), value: f.coin.value }]);
      await db.payment.update({
        where: { id },
        data: { ...before, coinOutpoint: own, extraCoins },
      });
      onChain(f);
      const psbt = chain.txs.get(f.txid)!;
      chain.txs.clear();
      // However many runs it takes, whether the indexer answers nothing or an error.
      for (let run = 0; run < 3; run++) {
        chain.failTxs = run === 2;
        expect((await sync.syncPayment(id)).skipped).toEqual([]);
        expect(await row(id)).toMatchObject({ extraCoins, disputedExtras: null });
      }
      chain.failTxs = false;
      chain.txs.set(f.txid, psbt);
      await sync.syncPayment(id);
      expect(await row(id)).toMatchObject({ status, coinOutpoint: own, extraCoins: null });
      expect(await remembered(id)).toEqual([`${f.txid}:0`]);
    }
  );

  /** Settled early, with `count` coins of the buyer's left at the open script, already recorded. */
  const withExtras = async (count: number) => {
    const { id, openScript } = await registered("released", before);
    const own = spendIt(coin(openScript, 100_000));
    const extras = Array.from({ length: count }, () =>
      coin(openScript, 100_000, { expiresAt: inWindow() })
    );
    await db.payment.update({ where: { id }, data: { coinOutpoint: refOf(own) } });
    const data = { extraCoins: listOf(extras) };
    await db.payment.update({ where: { id }, data });
    return { id, extras };
  };
  const listOf = (coins: FakeCoin[]) =>
    JSON.stringify(coins.map((c) => ({ outpoint: refOf(c), value: c.value })));

  it("keeps an extra coin whose renewal is not indexed yet, then follows its successor", async () => {
    const { id, extras } = await withExtras(1);
    const appear = renewIt(extras[0]);
    await sync.syncPayment(id);
    expect((await row(id)).extraCoins).toBe(listOf(extras));
    expect((await listed()).tick).toEqual([id]);

    const next = appear();
    next.expiresAt = inWindow();
    expect((await sync.syncPayment(id)).pending).toEqual([spend(id, "renew", next)]);
    expect((await row(id)).extraCoins).toBe(listOf([next]));
    chain.txs.set(spendIt(next).arkTxId!, fixture("open.refund").psbt);
    await sync.syncPayment(id);
    expect((await row(id)).extraCoins).toBeNull();
    expect((await listed()).tick).toEqual([]);
  });

  it("keeps an extra coin reported spent before the transaction that spent it", async () => {
    const { id, extras } = await withExtras(1);
    Object.assign(extras[0], { isSpent: true, spentBy: "cd".repeat(32) });
    await sync.syncPayment(id);
    expect((await row(id)).extraCoins).toBe(listOf(extras));
    chain.txs.set(spendIt(extras[0]).arkTxId!, fixture("open.refund").psbt);
    await sync.syncPayment(id);
    expect((await row(id)).extraCoins).toBeNull();
  });

  it.each(["open", "disputed"] as const)(
    "two coins (%s script) renewed together: none forgotten while one renewal is not indexed",
    async (at) => {
      const { id, extras } = await withExtras(2);
      if (at === "disputed") {
        const { disputeScript } = await row(id);
        for (const c of extras) c.script = disputeScript!;
        const disputedExtras = JSON.stringify(extras.map(refOf));
        await db.payment.update({ where: { id }, data: { extraCoins: null, disputedExtras } });
      }
      const refs = async () => {
        const { extraCoins } = await row(id);
        const open = extraCoins && (JSON.parse(extraCoins) as { outpoint: string }[]);
        return open ? open.map((c) => c.outpoint) : await remembered(id);
      };
      const appear = renewIt(extras[0]);
      Object.assign(extras[1], { isSpent: true, settledBy: extras[0].settledBy });
      const first = appear();
      await sync.syncPayment(id);
      // The one indexed goes before the other is seen: the payment must still be there.
      chain.txs.set(spendIt(first).arkTxId!, fixture("open.refund").psbt);
      await sync.syncPayment(id);
      expect(await refs()).toEqual(extras.map(refOf));
      const second = appear();
      await sync.syncPayment(id);
      expect(await refs()).toEqual([refOf(second)]);
    }
  );

  it("does not take the payment's own disputed coin, shown before its spend, for another", async () => {
    const f = fixture("open.dispute");
    const id = await fromFixture(f, "paid");
    onChain(f);
    const own = chain.coins[0] as FakeCoin;
    const { isSpent, spentBy, arkTxId } = own;
    Object.assign(own, { isSpent: false, spentBy: undefined, arkTxId: undefined });
    const { disputeScript } = await row(id);
    coin(disputeScript!, f.coin.value, { txid: f.txid });
    await sync.syncPayment(id);
    Object.assign(own, { isSpent, spentBy, arkTxId });
    await sync.syncPayment(id);
    expect(await row(id)).toMatchObject({
      status: "disputed",
      coinOutpoint: `${f.txid}:0`,
      disputedExtras: null,
    });
  });

  it("a run with a stale view overwrites nothing", async () => {
    const { id, other } = await settled("released");
    const stale = (await sync.loadRows([id]))[0];
    await sync.syncPayment(id);
    spendIt(other);
    expect((await sync.syncRows([stale], new Date())).pending).toEqual([]);
    expect(await remembered(id)).toEqual([refOf(other)]);
  });

  it("the public sync reads such a settled payment", async () => {
    const { id } = await settled("refunded");
    expect(await sync.syncPublicPayment(id)).toEqual({ status: "refunded", read: true });
  });

  it("the migration puts settled payments that may have one up for a single read", async () => {
    const sql = readFileSync(
      join(
        process.cwd(),
        "prisma/migrations/20261228300200_payment_disputed_extras_backfill/migration.sql"
      ),
      "utf8"
    );
    const twice = await settled("released", { ...before, flags: "extra_coin,late" });
    const once = await registered("released", { flags: "extra_coin" });
    const plain = await registered("released");
    const open = await registered("paid", { flags: "extra_coin" });
    const blind = await registered("released", { flags: "extra_coin", disputeScript: null });
    const long = new Date(Date.now() - 30 * DAY);
    await db.payment.updateMany({ data: { disputedExtras: null, watchedAt: long } });
    const live = await registered("paid", { ...afterT, watchedAt: new Date(Date.now() - MINUTE) });
    await db.$executeRawUnsafe(sql);
    // Behind the money that was already waiting.
    const { items } = await lists.watchPage(new Date(Date.now() + MINUTE));
    const queue = items.map((item) => item.id);
    expect(queue.indexOf(live.id)).toBeLessThan(
      Math.min(queue.indexOf(twice.id), queue.indexOf(once.id))
    );
    const marked = await db.payment.findMany({ where: { disputedExtras: "[]" } });
    expect(marked.map((p) => p.id).sort()).toEqual([twice.id, once.id].sort());
    expect([plain.id, open.id, blind.id]).not.toContain(marked[0].id);

    chain.coins = chain.coins.filter((c) => c === twice.other);
    await sync.syncPayment(twice.id);
    expect(await remembered(twice.id)).toEqual([refOf(twice.other)]);
    chain.coins = [];
    await sync.syncPayment(once.id);
    expect(await remembered(once.id)).toBeNull();
  });
});

describe("syncPayment: the coin's chain and overlapping runs (R-P2-28)", () => {
  it.each([
    ["the renewed coin still funded", 100_000, 99_800],
    ["the renewed coin out of the funded band", 99_250, 99_100],
  ])("a run that lost the renewal judges no other coin: %s", async (_label, oldValue, newValue) => {
    const { id, openScript } = await registered("paid");
    const C = "c1".repeat(32);
    const old = coin(openScript, oldValue, {
      isSpent: true,
      spentBy: "d1".repeat(32),
      settledBy: C,
    });
    const renewed = coin(openScript, newValue, { commitmentTxIds: [C] });
    await db.payment.update({ where: { id }, data: { coinOutpoint: `${old.txid}:0` } });
    const stale = (await sync.loadRows([id]))[0];
    // Another run (the public sync) follows the renewal first.
    await sync.syncPayment(id);
    expect((await row(id)).coinOutpoint).toBe(`${renewed.txid}:0`);
    // The overlapping run still holds the row it read before: its renewal update loses.
    const result = await sync.syncRows([stale], new Date());
    expect(result.pending).toEqual([]);
    expect(await row(id)).toMatchObject({
      status: "paid",
      coinOutpoint: `${renewed.txid}:0`,
      extraCoins: null,
      flags: null,
    });
  });

  it("stops at the step limit without judging the chain's tail, then finishes it", async () => {
    const { id, openScript } = await registered("paid");
    const commitment = (i: number) => String(i).padStart(64, "a");
    const coins: FakeCoin[] = [];
    for (let i = 0; i < 10; i++) {
      coins.push(
        coin(openScript, 100_000, {
          commitmentTxIds: [commitment(i)],
          ...(i < 9 ? { isSpent: true, settledBy: commitment(i + 1) } : {}),
        })
      );
    }
    await db.payment.update({ where: { id }, data: { coinOutpoint: `${coins[0].txid}:0` } });

    const first = await sync.syncPayment(id);
    expect(first.pending).toEqual([]);
    expect(await row(id)).toMatchObject({
      coinOutpoint: `${coins[8].txid}:0`, // 8 renewals followed, then the step limit
      extraCoins: null,
      flags: null,
    });

    await sync.syncPayment(id);
    expect(await row(id)).toMatchObject({
      status: "paid",
      coinOutpoint: `${coins[9].txid}:0`,
      extraCoins: null,
      flags: null,
    });
  });

  it("does not mark paid over a coin another run recorded", async () => {
    const { id, openScript } = await registered();
    const stale = (await sync.loadRows([id]))[0];
    const band = coin(openScript, 99_500, { createdAt: new Date(Date.now() - 2 * MINUTE) });
    await sync.syncPayment(id); // records the underpaid coin
    expect((await row(id)).coinOutpoint).toBe(`${band.txid}:0`);

    // The stale run saw no coin recorded and only a full coin.
    chain.coins = chain.coins.filter((c) => c !== band);
    coin(openScript, 100_000);
    const result = await sync.syncRows([stale], new Date());
    expect(result.transitions).toEqual([]);
    expect(await row(id)).toMatchObject({
      status: "awaiting_payment",
      coinOutpoint: `${band.txid}:0`,
      paidAmount: BigInt(99_500),
    });
  });

  it("moves an underpaid payment whose coin is bounced to refunded, flagged", async () => {
    const f = fixture("open.bounce");
    const id = await fromFixture(f, "awaiting_payment");
    onChain(f);
    const result = await sync.syncPayment(id);
    expect(result.transitions).toEqual([
      expect.objectContaining({ from: "awaiting_payment", to: "refunded", spend: "bounce" }),
    ]);
    expect(await row(id)).toMatchObject({ status: "refunded", flags: "bounced" });
  });

  it("stops at an ambiguous renewal: flag only, no coin judged", async () => {
    const { id, openScript } = await registered("paid");
    const C = "c2".repeat(32);
    const mine = coin(openScript, 100_000, { isSpent: true, settledBy: C });
    coin(openScript, 100_000, { isSpent: true, settledBy: C }); // an extra coin renewed with it
    coin(openScript, 99_900, { commitmentTxIds: [C] });
    coin(openScript, 99_850, { commitmentTxIds: [C] });
    await db.payment.update({ where: { id }, data: { coinOutpoint: `${mine.txid}:0` } });
    const result = await sync.syncPayment(id);
    expect(result.pending).toEqual([]);
    expect(await row(id)).toMatchObject({
      coinOutpoint: `${mine.txid}:0`,
      extraCoins: null,
      flags: "ambiguous_renewal",
    });
  });

  it("still renews and claims every coin after an ambiguous renewal (R-P2-29)", async () => {
    const now = new Date();
    const { id, openScript } = await registered("paid", {
      claimAt: new Date(now.getTime() - MINUTE),
    });
    const C = "c4".repeat(32);
    const soon = new Date(now.getTime() + 18 * 60 * MINUTE); // in the window, not overdue
    const mine = coin(openScript, 100_000, { isSpent: true, settledBy: C });
    coin(openScript, 100_000, { isSpent: true, settledBy: C });
    const a = coin(openScript, 99_900, { commitmentTxIds: [C], expiresAt: soon });
    const b = coin(openScript, 99_850, { commitmentTxIds: [C], expiresAt: soon });
    await db.payment.update({ where: { id }, data: { coinOutpoint: `${mine.txid}:0` } });

    const result = await sync.syncPayment(id, now);
    const ref = (c: FakeCoin) => `${c.txid}:0`;
    expect(result.pending).toEqual(
      expect.arrayContaining([
        { paymentId: id, action: "renew", coin: ref(a) },
        { paymentId: id, action: "renew", coin: ref(b) },
        { paymentId: id, action: "claim", coin: ref(a) },
        { paymentId: id, action: "claim", coin: ref(b) },
      ])
    );
    expect(result.pending).toHaveLength(4);
    expect(await row(id)).toMatchObject({
      coinOutpoint: ref(mine),
      extraCoins: null,
      flags: "ambiguous_renewal",
    });
  });

  it("follows a renewal past a stranger's dust coin in its commitment, and bounces the dust", async () => {
    const { id, openScript } = await registered("paid");
    const C = "c7".repeat(32);
    const mine = coin(openScript, 100_000, { isSpent: true, settledBy: C });
    const renewed = coin(openScript, 100_000, { commitmentTxIds: [C] });
    const dust = coin(openScript, 330, { commitmentTxIds: [C] });
    await db.payment.update({ where: { id }, data: { coinOutpoint: `${mine.txid}:0` } });
    const result = await sync.syncPayment(id);
    expect(result.pending).toEqual([{ paymentId: id, action: "bounce", coin: `${dust.txid}:0` }]);
    expect(await row(id)).toMatchObject({ coinOutpoint: `${renewed.txid}:0`, flags: null });
  });

  it("lists fallback for disputed coins past arbitrateBy after an ambiguous renewal", async () => {
    const now = new Date();
    const C = "c8".repeat(32);
    const { id, disputeScript, openScript } = await registered("disputed", {
      claimAt: new Date(now.getTime() - 2 * MINUTE),
      arbitrateBy: new Date(now.getTime() - MINUTE),
    });
    const mine = coin(disputeScript, 100_000, { isSpent: true, settledBy: C });
    coin(disputeScript, 100_000, { isSpent: true, settledBy: C });
    const a = coin(disputeScript, 99_900, { commitmentTxIds: [C] });
    const b = coin(disputeScript, 99_850, { commitmentTxIds: [C] });
    coin(openScript, 100_000); // not at the disputed script: no fallback
    // A stranger's dust: the fallback's buyer output would be below dust, so it is never listed.
    const unpayable = PAYMENT_PARAMS.fee + 329;
    for (let i = 0; i < 8; i++) coin(disputeScript, unpayable);
    await db.payment.update({ where: { id }, data: { coinOutpoint: `${mine.txid}:0` } });
    const result = await sync.syncPayment(id, now);
    expect(result.pending).toEqual(
      expect.arrayContaining(
        [a, b].map((c) => ({ paymentId: id, action: "fallback", coin: `${c.txid}:0` }))
      )
    );
    expect(result.pending).toHaveLength(2);

    // Before the arbiter's deadline nothing is listed.
    await db.payment.update({
      where: { id },
      data: { arbitrateBy: new Date(now.getTime() + MINUTE) },
    });
    expect((await sync.syncPayment(id, now)).pending).toEqual([]);
  });

  it("still renews and claims an extra coin after an unclassified spend, never bounces", async () => {
    const f = fixture("open.claim");
    const id = await fromFixture(f, "paid");
    const now = new Date();
    const leaves = JSON.parse((await row(id)).contractLeaves!);
    leaves.open.claim = "51";
    await db.payment.update({
      where: { id },
      data: { contractLeaves: JSON.stringify(leaves), claimAt: new Date(now.getTime() - MINUTE) },
    });
    onChain(f);
    // A funded extra coin (the fixture's own amount).
    const extra = coin(f.coin.script, f.params.amount, {
      expiresAt: new Date(now.getTime() + 18 * 60 * MINUTE),
    });
    coin(f.coin.script, 500); // not funded: a bounce candidate, but not on an unfinished walk

    const result = await sync.syncPayment(id, now);
    expect(result.pending).toEqual([
      { paymentId: id, action: "renew", coin: `${extra.txid}:0` },
      { paymentId: id, action: "claim", coin: `${extra.txid}:0` },
    ]);
    expect(await row(id)).toMatchObject({
      status: "paid",
      flags: "unclassified",
      extraCoins: null,
    });
  });

  it("does not take a later preconfirmed payment for the renewal (R-P2-29)", async () => {
    const { id, openScript } = await registered("paid");
    const C = "c5".repeat(32);
    const mine = coin(openScript, 100_000, { isSpent: true, settledBy: C });
    const renewed = coin(openScript, 99_900, { commitmentTxIds: [C], isPreconfirmed: false });
    // A second payment by an Arkade transaction: it lists its ancestors' commitments, C included.
    const later = coin(openScript, 100_000, {
      commitmentTxIds: ["c6".repeat(32), C],
      isPreconfirmed: true,
    });
    await db.payment.update({ where: { id }, data: { coinOutpoint: `${mine.txid}:0` } });
    await sync.syncPayment(id);
    expect(await row(id)).toMatchObject({
      coinOutpoint: `${renewed.txid}:0`,
      extraCoins: JSON.stringify([{ outpoint: `${later.txid}:0`, value: 100_000 }]),
      flags: "extra_coin",
    });
  });

  it("keeps the flag of a won write when a later compare-and-set of the run loses", async () => {
    const { id, openScript } = await registered();
    coin(openScript, 99_500); // underpaid
    const original = db.payment.updateMany.bind(db.payment);
    // The expiry update that follows the underpaid record loses (another run moved the row).
    const spy = vi
      .spyOn(db.payment, "updateMany")
      .mockImplementation(((args: Parameters<typeof original>[0]) =>
        args.data && "vtxoExpiresAt" in args.data && !("paidAmount" in args.data)
          ? Promise.resolve({ count: 0 })
          : original(args)) as never);
    try {
      const result = await sync.syncPayment(id);
      expect(result.pending).toEqual([]);
    } finally {
      spy.mockRestore();
    }
    expect(await row(id)).toMatchObject({ paidAmount: BigInt(99_500), flags: "underpaid" });
  });

  it("keeps each coin's role when an extra coin is renewed with the payment's", async () => {
    const { id, openScript } = await registered("paid");
    const C = "c3".repeat(32);
    const mine = coin(openScript, 100_000, { isSpent: true, settledBy: C });
    coin(openScript, 99_900, { isSpent: true, settledBy: C });
    const a = coin(openScript, 99_998, { commitmentTxIds: [C] });
    const b = coin(openScript, 99_898, { commitmentTxIds: [C] });
    await db.payment.update({ where: { id }, data: { coinOutpoint: `${mine.txid}:0` } });
    await sync.syncPayment(id);
    expect(await row(id)).toMatchObject({
      coinOutpoint: `${a.txid}:0`,
      extraCoins: JSON.stringify([{ outpoint: `${b.txid}:0`, value: 99_898 }]),
      flags: "extra_coin",
    });
  });
});

describe("runTick", () => {
  it("keeps watching an expired payment's underpaid coin past arbitrateBy", async () => {
    const now = new Date();
    const { id, openScript } = await registered("expired", {
      expiresAt: new Date(now.getTime() - 60 * MINUTE),
      claimAt: new Date(now.getTime() - 2 * MINUTE),
      arbitrateBy: new Date(now.getTime() - MINUTE),
    });
    const band = coin(openScript, 99_500);
    await db.payment.update({
      where: { id },
      data: { coinOutpoint: `${band.txid}:0`, paidAmount: BigInt(99_500), flags: "underpaid" },
    });
    const report = await tick.runTick(now);
    expect(report.pending).toContainEqual({
      paymentId: id,
      action: "claim",
      coin: `${band.txid}:0`,
    });
  });

  it("expires unpaid checkouts past their expiry, after syncing them", async () => {
    const past = { expiresAt: new Date(Date.now() - MINUTE) };
    const created = await registered("created", {
      ...past,
      contractAddress: null,
      contractParams: null,
    });
    const unpaid = await registered("awaiting_payment", past);
    const late = await registered("awaiting_payment", past);
    const fresh = await registered("created", { contractAddress: null, contractParams: null });
    // `late` and `unpaid` share PAYMENT_PARAMS, hence the script: give `late` its own address.
    await db.payment.update({
      where: { id: unpaid.id },
      data: { contractAddress: addressOf("5120" + "66".repeat(32), OPERATOR) },
    });
    coin(late.openScript, 100_000);

    const report = await tick.runTick(new Date());
    const moves = report.transitions.map((t) => `${t.paymentId}:${t.from}→${t.to}`).sort();
    expect(moves).toEqual(
      [
        `${created.id}:created→expired`,
        `${unpaid.id}:awaiting_payment→expired`,
        `${late.id}:awaiting_payment→paid`,
      ].sort()
    );
    expect((await row(fresh.id)).status).toBe("created");
    expect((await row(late.id)).status).toBe("paid");
  });

  const stale = (minutes: number, status: Status = "created") =>
    registered(status, {
      expiresAt: new Date(Date.now() - minutes * MINUTE),
      ...(status === "created" ? { contractAddress: null, contractParams: null } : {}),
    });

  it("expires at most `limit` checkouts per pass, oldest first, each with one event", async () => {
    const ids: string[] = [];
    for (const minutes of [1, 5, 3, 2, 4]) ids.push((await stale(minutes)).id);
    const options = { deadline: Date.now() + 30_000, limit: 3 };
    const first = await tick.expireStale(new Date(), options);
    expect(first.map((t) => t.paymentId).sort()).toEqual([ids[1], ids[4], ids[2]].sort());
    const second = await tick.expireStale(new Date(), options);
    expect(second.map((t) => t.paymentId).sort()).toEqual([ids[0], ids[3]].sort());
    expect(await tick.expireStale(new Date(), options)).toEqual([]);
    for (const id of ids) {
      expect(await db.webhookEvent.count({ where: { paymentId: id } })).toBe(1);
    }
  });

  it("expires no contract whose coins were not read since its deadline, and nothing past its own", async () => {
    // Never read, or read for the last time before the deadline: a payment may be there, unseen.
    const unread = await stale(100, "awaiting_payment");
    const early = await stale(100, "awaiting_payment");
    await lists.stampSynced([early.id], new Date(Date.now() - 101 * MINUTE));
    const { id } = await stale(1);
    const late = { deadline: Date.now() - 1, limit: 10 };
    expect(await tick.expireStale(new Date(), late)).toEqual([]);
    const won = await tick.expireStale(new Date(), { ...late, deadline: Date.now() + 30_000 });
    expect(won.map((t) => t.paymentId)).toEqual([id]);
    await lists.stampSynced([early.id], new Date());
    const read = await tick.expireStale(new Date(), { ...late, deadline: Date.now() + 30_000 });
    expect(read.map((t) => t.paymentId)).toEqual([early.id]);
    expect((await row(unread.id)).status).toBe("awaiting_payment");
  });

  it("submits the spends without waiting for the expiry pass", async () => {
    const paid = await registered("paid", { claimAt: new Date(Date.now() - MINUTE) });
    const c = coin(paid.openScript, 100_000);
    await db.payment.update({ where: { id: paid.id }, data: { coinOutpoint: `${c.txid}:0` } });
    const { id } = await stale(1);
    const original = db.payment.findMany.bind(db.payment);
    // The expiry pass is held until the spends were handed over.
    const spy = vi
      .spyOn(db.payment, "findMany")
      .mockImplementation(((args: Parameters<typeof original>[0]) =>
        args?.where && "expiresAt" in args.where
          ? vi.waitFor(() => expect(spendCalls).toHaveLength(1)).then(() => original(args))
          : original(args)) as never);
    try {
      const report = await tick.runTick(new Date());
      expect(report.spends).toHaveLength(1);
      expect(report.transitions.map((t) => t.paymentId)).toEqual([id]);
    } finally {
      spy.mockRestore();
    }
  });

  it("delivers more than one batch of webhook events per run", async () => {
    // A URL without its secret: each event is due, then settled as `no_endpoint` with no request.
    await db.merchant.update({
      where: { pubkey: merchantPubkey },
      data: { webhookUrl: "https://shop.example/hook" },
    });
    const count = DELIVERY_BATCH + 5;
    for (let i = 0; i < count; i++) await stale(1);
    const report = await tick.runTick(new Date());
    expect(report.transitions).toHaveLength(count);

    expect(report.webhooks.noEndpoint).toBe(count);
    expect(await db.webhookEvent.count({ where: { status: "pending" } })).toBe(0);
  });

  it("a sync out of time leaves payments unsynced and does not expire them", async () => {
    const unpaid = await stale(1, "awaiting_payment");
    const created = await stale(1);
    const report = await tick.runTick(new Date(), { syncBudgetMs: 0 });
    expect(report).toMatchObject({ watched: 1, covered: 0, deferred: 1 });
    expect(chain.getVtxosCalls).toEqual([]);
    expect(report.transitions.map((t) => t.paymentId)).toEqual([created.id]);
    expect((await row(unpaid.id)).status).toBe("awaiting_payment");
  });

  /** `count` payments whose coin was spent by a transaction read again on every sync. */
  async function stuckWalks(count: number) {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const script = "5120" + (i + 1).toString(16).padStart(64, "0");
      const { id } = await registered("paid", { contractAddress: addressOf(script, OPERATOR) });
      const c = coin(script, 100_000, {
        isSpent: true,
        spentBy: "ab".repeat(32),
        arkTxId: "cd".repeat(32),
      });
      await db.payment.update({ where: { id }, data: { coinOutpoint: `${c.txid}:0` } });
      ids.push(id);
    }
    return ids;
  }

  it("stops syncing within a few seconds of the deadline when the walks are slow", async () => {
    const ids = await stuckWalks(150);
    chain.txDelayMs = 50; // 7.5 s of sequential reads in all
    const started = Date.now();
    const { items } = await lists.watchPage(new Date());
    const result = await syncWithin(items, new Date(), started + 100);
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(result.synced).toBeGreaterThan(0);
    expect(result.synced + result.skipped.length).toBe(ids.length);
    expect(result.skipped.length).toBeGreaterThan(0);
  }, 30_000);

  it("gives up on a sync that never answers: its payments are skipped", async () => {
    const ids = await stuckWalks(2);
    chain.txDelayMs = Infinity;
    const { items } = await lists.watchPage(new Date());
    const result = await syncWithin(items, new Date(), Date.now() + 100, { graceMs: 100 });
    expect(result.synced).toBe(0);
    expect(result.skipped.sort()).toEqual(ids.sort());
  });

  it("goes on with expiry and delivery when the spends throw", async () => {
    const paid = await registered("paid", { claimAt: new Date(Date.now() - MINUTE) });
    const c = coin(paid.openScript, 100_000);
    await db.payment.update({ where: { id: paid.id }, data: { coinOutpoint: `${c.txid}:0` } });
    const { id } = await stale(1);
    spendFailure.error = new Error("database down");
    try {
      const report = await tick.runTick(new Date());
      expect(report.spends).toEqual([]);
      expect(report.transitions.map((t) => t.paymentId)).toEqual([id]);
    } finally {
      spendFailure.error = null;
    }
  });

  it("queries the indexer in batches of at most 200 scripts", async () => {
    for (let i = 0; i < 205; i++) {
      await registered("paid", {
        contractAddress: addressOf("5120" + i.toString(16).padStart(64, "0"), OPERATOR),
        coinOutpoint: `${"ee".repeat(32)}:${i}`,
      });
    }
    const { items } = await lists.watchPage(new Date());
    await sync.syncRows(await sync.loadRows(items.map((i) => i.id)), new Date());
    // Each payment watches its open and its disputed script (shared here: same params): 206. A
    // payment's scripts are never split between calls: 100 payments go in one.
    expect(chain.getVtxosCalls).toHaveLength(3);
    for (const call of chain.getVtxosCalls) expect(call.length).toBeLessThanOrEqual(200);
    expect(new Set(chain.getVtxosCalls.flat()).size).toBe(206);
  }, 30_000);

  it("does not expire a payment whose indexer batch failed in this run", async () => {
    const { id, openScript } = await registered("awaiting_payment", {
      expiresAt: new Date(Date.now() - MINUTE),
    });
    chain.failScripts.add(openScript);
    const report = await tick.runTick(new Date());
    expect(report.transitions).toEqual([]);
    expect((await row(id)).status).toBe("awaiting_payment");

    chain.failScripts.clear();
    await tick.runTick(new Date());
    expect((await row(id)).status).toBe("expired");
  });

  it("does not double-transition when two ticks overlap (Review Focus 5)", async () => {
    const { id, openScript } = await registered();
    coin(openScript, 100_000);
    const [a, b] = await Promise.all([tick.runTick(new Date()), tick.runTick(new Date())]);
    expect([...a.transitions, ...b.transitions].filter((t) => t.paymentId === id)).toHaveLength(1);
  });

  it("lists the keyless spends due: claim after T, fallback after T2, renewal in the window", async () => {
    const now = new Date();
    const day = 24 * 60 * MINUTE;
    // Claim due: paid, T passed, the coin far from expiry.
    const paid = await registered("paid", {
      claimAt: new Date(now.getTime() - MINUTE),
      disputeScript: "5120" + "77".repeat(32), // each payment has its own
    });
    const c1 = coin(paid.openScript, 100_000);
    await db.payment.update({ where: { id: paid.id }, data: { coinOutpoint: `${c1.txid}:0` } });
    // Fallback due and renewal due: disputed, T2 passed, the coin inside the 1-day window.
    const disputed = await registered("disputed", {
      arbitrateBy: new Date(now.getTime() - MINUTE),
      contractAddress: addressOf("5120" + "88".repeat(32), OPERATOR),
    });
    const c2 = coin(disputed.disputeScript, 100_000, {
      expiresAt: new Date(now.getTime() + day / 2),
    });
    await db.payment.update({
      where: { id: disputed.id },
      data: { coinOutpoint: `${c2.txid}:0` },
    });

    const report = await tick.runTick(now);
    expect(report.pending).toEqual(
      expect.arrayContaining([
        { paymentId: paid.id, action: "claim", coin: `${c1.txid}:0` },
        { paymentId: disputed.id, action: "fallback", coin: `${c2.txid}:0` },
        { paymentId: disputed.id, action: "renew", coin: `${c2.txid}:0` },
      ])
    );
    expect(report.pending.filter((p) => p.paymentId === paid.id)).toHaveLength(1);

    // The tick submits what the sync listed except renewals (the renew route's, R-P2-31), and
    // reports what each spend did.
    const txs = report.pending.filter((p) => p.action !== "renew");
    expect(spendCalls).toEqual([txs]);
    expect(report.spends).toEqual(txs.map((p) => ({ ...p, outcome: "submitted", txid: "t" })));
    expect(renewCalls).toEqual([]);
  });

  it("flags renew_overdue a coin less than 12 h from expiry, not one inside the window only", async () => {
    const hour = 60 * MINUTE;
    const now = new Date();
    // Renewal due (24 h window) but 18 h left: listed, not overdue.
    const due = await registered("paid", { disputeScript: "5120" + "77".repeat(32) });
    const c1 = coin(due.openScript, 100_000, { expiresAt: new Date(now.getTime() + 18 * hour) });
    await db.payment.update({ where: { id: due.id }, data: { coinOutpoint: `${c1.txid}:0` } });
    // 6 h left on the payment's coin, and on an extra coin of another payment.
    const late = await registered("paid", {
      contractAddress: addressOf("5120" + "99".repeat(32), OPERATOR),
    });
    const c2 = coin(late.disputeScript, 100_000, {
      expiresAt: new Date(now.getTime() + 6 * hour),
    });
    await db.payment.update({
      where: { id: late.id },
      data: { status: "disputed", coinOutpoint: `${c2.txid}:0` },
    });
    const extra = await registered("paid", {
      contractAddress: addressOf("5120" + "aa".repeat(32), OPERATOR),
      disputeScript: "5120" + "78".repeat(32),
    });
    const own = coin("5120" + "aa".repeat(32), 100_000);
    coin("5120" + "aa".repeat(32), 100_000, { expiresAt: new Date(now.getTime() + 6 * hour) });
    await db.payment.update({ where: { id: extra.id }, data: { coinOutpoint: `${own.txid}:0` } });

    const report = await tick.runTick(now);
    expect(report.pending).toContainEqual({
      paymentId: due.id,
      action: "renew",
      coin: `${c1.txid}:0`,
    });
    expect((await row(due.id)).flags).toBeNull();
    expect((await row(late.id)).flags).toBe("renew_overdue");
    expect((await row(extra.id)).flags).toContain("renew_overdue");
  });

  it("the renew job syncs and hands every listed spend to renewPending, within 240 s", async () => {
    const day = 24 * 60 * MINUTE;
    const now = new Date();
    const paid = await registered("paid", { claimAt: new Date(now.getTime() - MINUTE) });
    const c1 = coin(paid.openScript, 100_000, { expiresAt: new Date(now.getTime() + day / 2) });
    await db.payment.update({ where: { id: paid.id }, data: { coinOutpoint: `${c1.txid}:0` } });

    const before = Date.now();
    const report = await renew.runRenewals(now);
    const after = Date.now();
    expect(renewCalls).toHaveLength(1);
    // All of them: renewPending holds the coins the tick is also spending (here, the claim).
    expect(renewCalls[0].pending).toEqual(report.pending);
    expect(report.pending).toEqual(
      expect.arrayContaining([
        { paymentId: paid.id, action: "claim", coin: `${c1.txid}:0` },
        { paymentId: paid.id, action: "renew", coin: `${c1.txid}:0` },
      ])
    );
    // The deadline is RENEW_BUDGET_MS from the job's start, which lies within [before, after].
    const startedAt = renewCalls[0].deadline - renew.RENEW_BUDGET_MS;
    expect(startedAt).toBeGreaterThanOrEqual(before);
    expect(startedAt).toBeLessThanOrEqual(after);
    expect(report.renewals).toEqual([
      {
        paymentId: paid.id,
        action: "renew",
        coin: `${c1.txid}:0`,
        outcome: "submitted",
        txid: "c",
      },
    ]);
    expect(spendCalls).toEqual([]);
  });

  it("the renew job calls nothing when no renewal is due", async () => {
    const { openScript } = await registered();
    coin(openScript, 100_000);
    const report = await renew.runRenewals(new Date());
    expect(report.renewals).toEqual([]);
    expect(renewCalls).toEqual([]);
  });

  it("submits nothing when no spend is due", async () => {
    const { openScript } = await registered();
    coin(openScript, 100_000);
    const report = await tick.runTick(new Date());
    expect(report.pending).toEqual([]);
    expect(report.spends).toEqual([]);
    expect(spendCalls).toEqual([]);
  });
});

describe("the watch loop", () => {
  const scriptOf = (n: number) => "5120" + (0x7000 + n).toString(16).padStart(64, "0");
  const DAY = 24 * 60 * MINUTE;
  /** A payment with its own scripts, so that its reads can fail alone. */
  const own = (n: number, status: Status = "paid", extra: Record<string, unknown> = {}) =>
    registered(status, {
      contractAddress: addressOf(scriptOf(n), OPERATOR),
      disputeScript: scriptOf(0x800 + n),
      ...extra,
    });
  const withCoin = async (n: number, expiresAt: Date, extra: Record<string, unknown> = {}) => {
    const c = coin(scriptOf(n), 100_000, { expiresAt });
    const { id } = await own(n, "paid", { coinOutpoint: `${c.txid}:0`, ...extra });
    return { id, ref: `${c.txid}:0` };
  };

  it("records the sync without moving updatedAt (the admin's date of a dispute)", async () => {
    const { id } = await withCoin(1, new Date(Date.now() + 6 * DAY));
    const before = await row(id);
    await db.payment.update({ where: { id }, data: { vtxoExpiresAt: null } });
    await sync.syncPayment(id); // records the expiry, through Prisma
    const { updatedAt, vtxoExpiresAt } = await row(id);
    const now = new Date();
    await tick.runTick(now);
    const after = await row(id);
    expect(after.updatedAt).toEqual(updatedAt);
    expect(after).toMatchObject({ lastSyncedAt: now, watchedAt: now });
    expect(before.lastSyncedAt).toBeNull();
    // PAYMENT_PARAMS' window is a day.
    expect(after.coinDueAt).toEqual(new Date(vtxoExpiresAt!.getTime() - DAY));
  });

  it("a payment that could not be read keeps its last sync, but loses its turn", async () => {
    const { id } = await own(1);
    chain.failScripts.add(scriptOf(1));
    const now = new Date();
    const report = await tick.runTick(now);
    expect(report).toMatchObject({ watched: 1, covered: 0, deferred: 1 });
    expect(await row(id)).toMatchObject({ lastSyncedAt: null, watchedAt: now });
  });

  it("records the nearest window of all its coins, extra ones included", async () => {
    const { id } = await withCoin(1, new Date(Date.now() + 6 * DAY));
    const soon = new Date(Date.now() + 2 * DAY);
    coin(scriptOf(1), 100_000, { expiresAt: soon });
    await sync.syncPayment(id);
    expect((await row(id)).coinDueAt).toEqual(new Date(soon.getTime() - DAY));
  });

  it("reads the others on their own when one payment's coins fail the shared call", async () => {
    const ids: string[] = [];
    for (let n = 0; n < 10; n++) ids.push((await own(n)).id);
    chain.failScripts.add(scriptOf(3));
    const result = await sync.syncRows(await sync.loadRows(ids), new Date());
    // Ten readable neighbours at most four at a time: one failure in the first group is not an outage.
    expect(result.skipped).toEqual([ids[3]]);
    expect(await db.payment.count({ where: { lastSyncedAt: { not: null } } })).toBe(9);
  });

  it("gives up after a few when the indexer is what failed", async () => {
    const ids: string[] = [];
    for (let n = 0; n < 20; n++) {
      ids.push((await own(n)).id);
      chain.failScripts.add(scriptOf(n));
    }
    const result = await sync.syncRows(await sync.loadRows(ids), new Date());
    expect(result.skipped.sort()).toEqual(ids.sort());
    // The shared call, then a few alone (four, and those started as they failed), each by its history
    // and by its unspent coins.
    expect(chain.getVtxosCalls.length).toBeGreaterThanOrEqual(1 + 4 * 2);
    expect(chain.getVtxosCalls.length).toBeLessThanOrEqual(1 + 7 * 2);
  });

  it("an indexer that never answers does not hold the run past its budget", async () => {
    for (let n = 0; n < 3; n++) {
      await own(n);
      chain.hangScripts.add(scriptOf(n));
    }
    const { items } = await lists.watchPage(new Date());
    const started = Date.now();
    const result = await syncWithin(items, new Date(), started + 100, { graceMs: 200 });
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(result).toMatchObject({ synced: 0, transitions: [], pending: [] });
    expect(result.skipped).toHaveLength(3);
  });

  it("times out one indexer call alone, then reads the neighbours", async () => {
    const ids = [(await own(1)).id, (await own(2)).id];
    chain.hangScripts.add(scriptOf(1));
    const started = Date.now();
    const result = await sync.syncRows(await sync.loadRows(ids), new Date());
    expect(result.skipped).toEqual([ids[0]]);
    expect(Date.now() - started).toBeLessThan(2 * sync.INDEXER_TIMEOUT_MS + 3_000);
  }, 30_000);

  it("the tick comes back for a coin to bounce on an expired payment, until it is gone", async () => {
    const { id } = await own(1, "expired", {
      expiresAt: new Date(Date.now() - DAY),
      arbitrateBy: new Date(Date.now() + 9 * DAY),
    });
    const dust = coin(scriptOf(1), 400);
    const bounce = { paymentId: id, action: "bounce", coin: `${dust.txid}:0` };
    // Seen first by the public sync, which submits nothing.
    await sync.syncPublicPayment(id);
    for (let i = 0; i < 2; i++) expect((await tick.runTick(new Date())).pending).toEqual([bounce]);
    chain.coins = [];
    await tick.runTick(new Date());
    expect((await row(id)).coinDueAt).toBeNull();
    expect((await lists.watchPage(new Date())).items).toEqual([]);
  });

  it("the renewal job takes a coin in its window however recently the tick read it", async () => {
    const { id, ref } = await withCoin(1, new Date(Date.now() + DAY / 2));
    const far = await withCoin(2, new Date(Date.now() + 6 * DAY));
    const now = new Date();
    await tick.runTick(now);
    chain.getVtxosCalls = [];
    const report = await renew.runRenewals(now);
    expect(report.pending).toEqual([{ paymentId: id, action: "renew", coin: ref }]);
    expect(report).toMatchObject({ watched: 2, covered: 1, deferred: 0 });
    // What the tick read lately and is not due is left to it.
    expect(chain.getVtxosCalls.flat()).not.toContain(scriptOf(2));
    // And the tick's queue did not move.
    expect((await row(id)).watchedAt).toEqual((await row(far.id)).watchedAt);
  });

  it("the tick still lists a claim the renewal job has just read", async () => {
    const { id, ref } = await withCoin(1, new Date(Date.now() + DAY / 2), {
      claimAt: new Date(Date.now() - MINUTE),
    });
    await renew.runRenewals(new Date());
    const report = await tick.runTick(new Date());
    expect(report.pending).toContainEqual({ paymentId: id, action: "claim", coin: ref });
  });

  it.each([
    ["the indexer fails", () => chain.failScripts.add(scriptOf(1)), {}],
    ["its sync is out of time", () => {}, { syncBudgetMs: 0 }],
  ])("a coin in its window is renewed even when %s", async (_label, breakIt, options) => {
    const { id, ref } = await withCoin(1, new Date(Date.now() + DAY / 2));
    const extra = coin(scriptOf(1), 100_000, { expiresAt: new Date(Date.now() + DAY / 2) });
    await sync.syncPayment(id);
    breakIt();
    const report = await renew.runRenewals(new Date(), options);
    expect(report).toMatchObject({ covered: 0, deferred: 1 });
    expect(renewCalls[0].pending).toEqual([
      { paymentId: id, action: "renew", coin: ref },
      { paymentId: id, action: "renew", coin: `${extra.txid}:0` },
    ]);
  });

  it("leaves to the tick a coin it could not read whose claim is due", async () => {
    const { id, ref } = await withCoin(1, new Date(Date.now() + DAY / 2), {
      claimAt: new Date(Date.now() - MINUTE),
    });
    await sync.syncPayment(id);
    expect(await sync.storedSpends([id], new Date())).toEqual([
      { paymentId: id, action: "renew", coin: ref },
      { paymentId: id, action: "claim", coin: ref },
    ]);
  });

  it("warns when money has not been read for too long", async () => {
    const { id } = await withCoin(1, new Date(Date.now() + 6 * DAY));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const about = () => warn.mock.calls.flat().filter((m) => /money not read/.test(String(m)));
    try {
      await tick.runTick(new Date());
      expect(about()).toEqual([]);
      await db.payment.update({
        where: { id },
        data: { lastSyncedAt: new Date(Date.now() - 3 * 60 * MINUTE) },
      });
      chain.failScripts.add(scriptOf(1));
      await tick.runTick(new Date());
      expect(about()).toEqual([
        "[tick] 1 payments with money not read for over 120 minutes, the oldest for 180",
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it("the public sync reads the indexer once per interval, whoever asks", async () => {
    const { id } = await own(1, "awaiting_payment");
    const now = Date.now();
    const at = (ms: number) => sync.syncPublicPayment(id, new Date(now + ms));
    await Promise.all(Array.from({ length: 10 }, () => at(0)));
    expect(chain.getVtxosCalls).toHaveLength(1);

    // Paid a moment later: told from the database within the interval, read right after it.
    coin(scriptOf(1), 100_000);
    expect(await at(lists.PUBLIC_SYNC_INTERVAL_MS - 1)).toEqual({
      status: "awaiting_payment",
      read: false,
      retryAfterMs: 1,
    });
    expect(chain.getVtxosCalls).toHaveLength(1);
    expect(await at(lists.PUBLIC_SYNC_INTERVAL_MS)).toEqual({ status: "paid", read: true });
    expect(chain.getVtxosCalls).toHaveLength(2);
  });

  it("the public sync keeps to its interval when the reads fail, and moves no tick turn", async () => {
    const { id } = await own(1, "awaiting_payment");
    chain.failScripts.add(scriptOf(1));
    for (let i = 0; i < 5; i++) await sync.syncPublicPayment(id);
    expect(chain.getVtxosCalls).toHaveLength(2); // one read: the history, then the unspent coins
    expect(await row(id)).toMatchObject({ lastSyncedAt: null, watchedAt: null });
  });

  it("the public sync reads nothing for a payment that cannot move", async () => {
    const created = await registered("created", { contractAddress: null, contractParams: null });
    const released = await own(1, "released");
    expect(await sync.syncPublicPayment(created.id)).toEqual({ status: "created", read: false });
    expect(await sync.syncPublicPayment(released.id)).toEqual({ status: "released", read: false });
    expect(await sync.syncPublicPayment("pay_unknown")).toBeNull();
    expect(chain.getVtxosCalls).toEqual([]);
  });
});

describe("addresses that cannot be read whole", () => {
  const scriptOf = (n: number) => "5120" + (0x9000 + n).toString(16).padStart(64, "0");
  const DAY = 24 * 60 * MINUTE;
  const own = (n: number, status: Status = "paid", extra: Record<string, unknown> = {}) =>
    registered(status, {
      contractAddress: addressOf(scriptOf(n), OPERATOR),
      disputeScript: scriptOf(0x800 + n),
      ...extra,
    });
  const withCoin = async (n: number, expiresAt: Date, extra: Record<string, unknown> = {}) => {
    const c = coin(scriptOf(n), 100_000, { expiresAt });
    const ref = `${c.txid}:0`;
    const { id } = await own(n, "paid", { coinOutpoint: ref, vtxoExpiresAt: expiresAt, ...extra });
    return { id, ref, c };
  };

  it("two scripts that never answer do not cost their chunk its sync (B1)", async () => {
    const ids: string[] = [];
    for (let n = 0; n < 25; n++) ids.push((await own(n)).id);
    chain.hangScripts.add(scriptOf(3)).add(scriptOf(17));
    const report = await tick.runTick(new Date());
    expect(report).toMatchObject({ covered: 23, deferred: 2 });
    for (const [n, id] of ids.entries()) {
      expect(Boolean((await row(id)).lastSyncedAt)).toBe(n !== 3 && n !== 17);
    }
  }, 60_000);

  it("claims the coin of a stuffed payment (B2)", async () => {
    const { id, ref } = await withCoin(1, new Date(Date.now() + 5 * DAY), {
      claimAt: new Date(Date.now() - MINUTE),
    });
    chain.stuffedScripts.add(scriptOf(1));
    const report = await tick.runTick(new Date());
    expect(report.pending).toContainEqual({ paymentId: id, action: "claim", coin: ref });
  }, 60_000);

  it("renews the coin of a stuffed payment again and again as it moves (B2)", async () => {
    const { id, ref, c } = await withCoin(1, new Date(Date.now() + DAY / 2));
    chain.stuffedScripts.add(scriptOf(1));
    let current = c;
    let renewals = 0;
    renewHook.run = (coinRef) => {
      expect(coinRef).toBe(`${current.txid}:0`);
      const commitment = (0xc000 + ++renewals).toString(16).padStart(64, "0");
      Object.assign(current, { isSpent: true, settledBy: commitment });
      // Close to its expiry again at once, so that the next run renews it.
      current = coin(scriptOf(1), 100_000, {
        commitmentTxIds: [commitment],
        expiresAt: new Date(Date.now() + DAY / 2),
      });
    };
    for (let i = 1; i <= 3; i++) {
      const report = await renew.runRenewals(new Date());
      expect(report.renewals).toHaveLength(1);
      expect(renewals).toBe(i);
      // Recorded by the job itself: the browsers' Claim now and Renew now spend this coin.
      expect((await row(id)).coinOutpoint).toBe(`${current.txid}:0`);
    }
    expect(ref).not.toBe(`${current.txid}:0`);
  }, 90_000);

  it("a chunk that runs out of time keeps the payments read by then", async () => {
    const ids: string[] = [];
    for (let n = 0; n < 25; n++) ids.push((await own(n)).id);
    chain.hangScripts.add(scriptOf(3)).add(scriptOf(17));
    const { items } = await lists.watchPage(new Date());
    const started = Date.now();
    const result = await syncWithin(items, new Date(), started + 100, { graceMs: 2_900 });
    expect(Date.now() - started).toBeLessThan(4_500);
    expect(result.synced).toBe(23);
    expect(result.skipped.sort()).toEqual([ids[3], ids[17]].sort());
  }, 30_000);

  it("reads a payment on its own after a read that was not whole, and shares again after one that was", async () => {
    const { id } = await withCoin(1, new Date(Date.now() + 5 * DAY));
    await own(2);
    await own(3);
    chain.stuffedScripts.add(scriptOf(1));
    await tick.runTick(new Date());
    expect(await row(id)).toMatchObject({ readFailures: 1, flags: null });
    // Its unspent and known coins were all read: that counts as a sync.
    expect((await row(id)).lastSyncedAt).not.toBeNull();

    const shared = () => chain.getVtxosCalls.filter((scripts) => scripts.length > 2);
    chain.getVtxosCalls = [];
    await tick.runTick(new Date());
    expect(shared()).toHaveLength(1);
    expect(shared()[0]).not.toContain(scriptOf(1));

    chain.stuffedScripts.clear();
    await tick.runTick(new Date());
    expect((await row(id)).readFailures).toBe(0);
    chain.getVtxosCalls = [];
    await tick.runTick(new Date());
    expect(shared()[0]).toContain(scriptOf(1));
  });

  it("never asks for a query without naming the page, nor for more pages than its cap", async () => {
    await withCoin(1, new Date(Date.now() + 5 * DAY));
    chain.stuffedScripts.add(scriptOf(1));
    await tick.runTick(new Date());
    // Four pages of history, then the unspent coins (one page): the thousand are never read.
    expect(chain.getVtxosCalls).toHaveLength(5);
  });

  it("flags a payment unreadable after 8 ticks, and nobody while the indexer is down", async () => {
    const { id } = await withCoin(1, new Date(Date.now() + 5 * DAY));
    const other = await own(2);
    chain.failScripts.add(scriptOf(1)).add(scriptOf(2));
    // Neither answers: not even the known coin, which this makes unknown.
    const known = chain.coins;
    chain.failOutpoints = true;
    await tick.runTick(new Date());
    expect((await row(id)).readFailures).toBe(0);

    chain.failOutpoints = false;
    chain.coins = known;
    chain.failScripts.delete(scriptOf(2));
    for (let i = 0; i < 8; i++) {
      expect((await row(id)).flags).toBeNull();
      await tick.runTick(new Date());
    }
    expect(await row(id)).toMatchObject({ readFailures: 8, flags: "unreadable" });
    expect(await row(other.id)).toMatchObject({ readFailures: 0, flags: null });
  });

  it("follows the known coin of a payment whose scripts do not answer at all", async () => {
    const { id, ref } = await withCoin(1, new Date(Date.now() + 5 * DAY), {
      claimAt: new Date(Date.now() - MINUTE),
      extraCoins: JSON.stringify([{ outpoint: `${"ee".repeat(32)}:0`, value: 100_000 }]),
    });
    chain.failScripts.add(scriptOf(1));
    const report = await tick.runTick(new Date());
    expect(report.pending).toContainEqual({ paymentId: id, action: "claim", coin: ref });
    // Some coin may be missing: not a sync, and the extra coin is not taken for gone.
    expect(report).toMatchObject({ covered: 0, deferred: 1 });
    expect((await row(id)).extraCoins).not.toBeNull();
  });

  it("the tick settles the known coins of money due it had no time to read", async () => {
    const past = { claimAt: new Date(Date.now() - MINUTE) };
    const paid = await withCoin(1, new Date(Date.now() + 5 * DAY), past);
    const far = await withCoin(2, new Date(Date.now() + 5 * DAY));
    const extra = `${"ee".repeat(32)}:0`;
    const disputed = await withCoin(3, new Date(Date.now() + 5 * DAY), {
      ...past,
      status: "disputed",
      arbitrateBy: new Date(Date.now() - MINUTE),
      extraCoins: JSON.stringify([{ outpoint: extra, value: 100_000 }]),
    });
    await db.payment.updateMany({ data: { lastSyncedAt: new Date() } });
    const report = await tick.runTick(new Date(), { syncBudgetMs: 0 });
    const spend = (paymentId: string, action: string, c: string) => ({
      paymentId,
      action,
      coin: c,
    });
    expect(new Set(report.pending)).toEqual(
      new Set([
        spend(paid.id, "claim", paid.ref),
        spend(disputed.id, "fallback", disputed.ref),
        spend(disputed.id, "claim", extra),
      ])
    );
    expect(report.pending.map((x) => x.paymentId)).not.toContain(far.id);
  });

  it("marks a stuffed payment paid by its unspent coin", async () => {
    const { id } = await own(1, "awaiting_payment");
    chain.stuffedScripts.add(scriptOf(1));
    const c = coin(scriptOf(1), 100_000);
    await tick.runTick(new Date());
    expect(await row(id)).toMatchObject({ status: "paid", coinOutpoint: `${c.txid}:0` });
  });

  it("follows the dispute of a stuffed payment to a coin already spent", async () => {
    // Nothing in the unspent coins leads there: each step is looked up by outpoint.
    const { id, c } = await withCoin(1, new Date(Date.now() + 5 * DAY));
    chain.stuffedScripts.add(scriptOf(1));
    Object.assign(c, { isSpent: true, spentBy: "ab".repeat(32), arkTxId: "cd".repeat(32) });
    await tick.runTick(new Date());
    expect(chain.outpointCalls.flat()).toContain(`${c.txid}:0`);
    expect((await row(id)).status).toBe("paid"); // the transaction is not indexed: nothing judged
  });

  it("covers mixed kinds across short runs while some addresses never answer", async () => {
    const ids: string[] = [];
    for (let n = 0; n < 160; n++) {
      const kind = n % 4;
      if (kind === 0) ids.push((await withCoin(n, new Date(Date.now() + 5 * DAY))).id);
      else if (kind === 1)
        ids.push((await own(n, "awaiting_payment", { expiresAt: new Date(Date.now() + DAY) })).id);
      else if (kind === 2)
        ids.push(
          (
            await withCoin(n, new Date(Date.now() + 5 * DAY), {
              claimAt: new Date(Date.now() - MINUTE),
            })
          ).id
        );
      else
        ids.push(
          (
            await own(n, "expired", {
              expiresAt: new Date(Date.now() - DAY),
              arbitrateBy: new Date(Date.now() + 5 * DAY),
            })
          ).id
        );
    }
    const hung = [5, 8, 42, 63, 99, 130];
    for (const n of hung) chain.hangScripts.add(scriptOf(n));
    const unread = async () =>
      (await db.payment.findMany({ where: { lastSyncedAt: null }, select: { id: true } })).map(
        (r) => r.id
      );
    let runs = 0;
    while ((await unread()).length > hung.length && runs < 6) {
      await tick.runTick(new Date(), { syncBudgetMs: 1_500 });
      runs++;
    }
    expect((await unread()).sort()).toEqual(hung.map((n) => ids[n]).sort());
    expect(runs).toBeLessThanOrEqual(3);
  }, 120_000);

  it("expires a checkout nobody could read a day after its deadline, not before", async () => {
    const at = (ms: number) => ({ expiresAt: new Date(Date.now() - ms) });
    const old = await own(1, "awaiting_payment", at(DAY + MINUTE));
    const recent = await own(2, "awaiting_payment", at(DAY - 5 * MINUTE));
    chain.failScripts.add(scriptOf(1)).add(scriptOf(2));
    const report = await tick.runTick(new Date());
    expect(report.transitions.map((t) => t.paymentId)).toEqual([old.id]);
    expect((await row(recent.id)).status).toBe("awaiting_payment");
    // A coin found later still counts.
    chain.failScripts.clear();
    coin(scriptOf(1), 100_000);
    await tick.runTick(new Date());
    expect((await row(old.id)).status).toBe("paid");
  });

  it("keeps bouncing after arbitrateBy, until the coins to bounce are gone", async () => {
    const { id } = await own(1, "expired", {
      expiresAt: new Date(Date.now() - 9 * DAY),
      arbitrateBy: new Date(Date.now() + MINUTE),
    });
    const dust = coin(scriptOf(1), 400);
    await tick.runTick(new Date());
    const later = new Date(Date.now() + 5 * MINUTE);
    expect((await tick.runTick(later)).pending).toEqual([
      { paymentId: id, action: "bounce", coin: `${dust.txid}:0` },
    ]);
    chain.coins = [];
    await tick.runTick(later);
    expect((await lists.watchPage(later)).items).toEqual([]);
  });

  it("the renewals go on when the bookkeeping around them fails", async () => {
    const { ref } = await withCoin(1, new Date(Date.now() + DAY / 2));
    const original = db.$queryRaw.bind(db);
    // The review of the watch list is the only selection of the job outside a transaction.
    const spy = vi
      .spyOn(db, "$queryRaw")
      .mockImplementation(((...args: unknown[]) =>
        String((args[0] as { raw?: string[] }).raw ?? "").includes("AS minutes")
          ? Promise.reject(new Error("database down"))
          : (original as (...a: unknown[]) => unknown)(...args)) as never);
    try {
      const report = await renew.runRenewals(new Date());
      expect(report.renewals.map((r) => r.coin)).toEqual([ref]);
    } finally {
      spy.mockRestore();
    }
  });

  it("the public sync backs off after a failed read, and says when to ask again", async () => {
    const { id } = await own(1, "awaiting_payment");
    chain.failScripts.add(scriptOf(1));
    const now = Date.now();
    const at = (ms: number) => sync.syncPublicPayment(id, new Date(now + ms));
    expect(await at(0)).toEqual({
      status: "awaiting_payment",
      read: false,
      retryAfterMs: lists.PUBLIC_SYNC_FAILED_MS,
    });
    const calls = chain.getVtxosCalls.length;
    expect(await at(20_000)).toMatchObject({ read: false, retryAfterMs: 10_000 });
    expect(chain.getVtxosCalls).toHaveLength(calls);
    chain.failScripts.clear();
    expect(await at(30_000)).toEqual({ status: "awaiting_payment", read: true });

    // Hard to read for the tick: rarer still, even though each read succeeds.
    await db.payment.update({ where: { id }, data: { readFailures: 1 } });
    expect(await at(60_000)).toMatchObject({ read: false, retryAfterMs: 30_000 });
    expect(await at(90_000)).toMatchObject({ read: true });
  });
});

describe("routes", () => {
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  let ip = 0;
  const req = (id: string, method = "GET", addr = `198.51.100.${++ip}`) =>
    new Request(`http://localhost/api/pay/${id}/sync`, {
      method,
      headers: { "x-forwarded-for": addr },
    });

  it("GET and POST /api/pay/:id/sync sync and return only the public status", async () => {
    const { id, openScript } = await registered();
    coin(openScript, 100_000);
    const res = await SYNC_POST(req(id, "POST"), ctx(id));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id, status: "paid", read: true });
    const again = await SYNC_GET(req(id), ctx(id));
    expect(await again.json()).toEqual({
      id,
      status: "paid",
      read: false,
      retryAfterMs: expect.any(Number),
    });
  });

  it("404s an unknown payment and rate-limits per IP", async () => {
    const res = await SYNC_GET(req("pay_nope"), ctx("pay_nope"));
    expect(res.status).toBe(404);
    const { id } = await registered();
    const statuses: number[] = [];
    for (let i = 0; i < 40; i++) {
      statuses.push((await SYNC_GET(req(id, "GET", "203.0.113.9"), ctx(id))).status);
    }
    expect(statuses).toContain(429);
    expect(statuses[0]).toBe(200);
  });

  it("GET /api/internal/tick requires the cron secret", async () => {
    const tickReq = (auth?: string) =>
      new Request("http://localhost/api/internal/tick", {
        headers: auth ? { authorization: auth } : {},
      });
    expect((await TICK_GET(tickReq())).status).toBe(401);
    expect((await TICK_GET(tickReq("Bearer wrong"))).status).toBe(401);
    const ok = await TICK_GET(tickReq(`Bearer ${CRON_SECRET}`));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({
      watched: 0,
      covered: 0,
      deferred: 0,
      transitions: expect.any(Number),
      spends: {},
    });
  });

  it("GET /api/internal/renew requires the cron secret and answers counts", async () => {
    const renewReq = (auth?: string) =>
      new Request("http://localhost/api/internal/renew", {
        headers: auth ? { authorization: auth } : {},
      });
    expect((await RENEW_GET(renewReq())).status).toBe(401);
    expect((await RENEW_GET(renewReq("Bearer wrong"))).status).toBe(401);
    const ok = await RENEW_GET(renewReq(`Bearer ${CRON_SECRET}`));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      watched: 0,
      covered: 0,
      deferred: 0,
      transitions: 0,
      renewals: {},
    });
  });
});

// A partial refund (merchant and buyer both signed): no real spend has run on mutinynet yet (the
// e2e scripts add one), so the transaction is assembled by the SDK's own builder.
describe("syncPayment: partial refund and refunded amounts", () => {
  const OFFER = JSON.stringify({
    merchantShare: 60_000,
    psbt: "cHNidP8=",
    checkpoints: ["cHNidP8="],
  });

  /** A payment whose coin was spent by `partialRefund` (or not yet), on the fake chain. */
  async function partiallyRefunded(where: "open" | "disputed", merchantShare: number) {
    const reg = await registered(where === "open" ? "paid" : "disputed", {
      merchantRefundOffer: OFFER,
      paidAmount: BigInt(PAYMENT_PARAMS.amount),
    });
    const script = where === "open" ? reg.openScript : reg.disputeScript;
    const funded = coin(script, PAYMENT_PARAMS.amount);
    funded.isSpent = true;
    await db.payment.update({
      where: { id: reg.id },
      data: { coinOutpoint: `${funded.txid}:0`, txids: JSON.stringify([funded.txid]) },
    });
    const noIndexer = {
      getVtxos: async () => {
        throw new Error("offline");
      },
      getVirtualTxs: async () => {
        throw new Error("offline");
      },
    };
    const client = await offlineClient(OPERATOR, { indexer: noIndexer as never });
    const spend = buildSpend("partialRefund", {
      params: PAYMENT_PARAMS,
      vtxo: {
        txid: funded.txid,
        vout: 0,
        value: funded.value,
        script,
        sourceTx: new Uint8Array([2, 0, 0, 0]),
      },
      at: where,
      split: { merchantShare },
    });
    const { arkTx, checkpoints } = await buildUnsignedTx(client, spend);
    funded.spentBy = checkpoints[0].id;
    funded.arkTxId = arkTx.id;
    chain.txs.set(arkTx.id, base64.encode(arkTx.toPSBT()));
    return { ...reg, txid: arkTx.id, funded };
  }

  for (const where of ["open", "disputed"] as const) {
    it(`moves ${where === "open" ? "paid" : "disputed"} → refunded, recording the buyer's leg, dropping the offer`, async () => {
      const { id, txid, funded } = await partiallyRefunded(where, 60_000);
      const now = new Date();
      const result = await sync.syncPayment(id, now);
      expect(result.transitions).toEqual([
        {
          paymentId: id,
          from: where === "open" ? "paid" : "disputed",
          to: "refunded",
          at: now,
          txid,
          spend: "partialRefund",
        },
      ]);
      expect(await row(id)).toMatchObject({
        status: "refunded",
        refundedAmount: BigInt(PAYMENT_PARAMS.amount - PAYMENT_PARAMS.fee - 60_000),
        settledAt: now,
        merchantRefundOffer: null,
        verdict: null,
        flags: null,
        txids: JSON.stringify([funded.txid, txid]),
      });
      const [event] = await db.webhookEvent.findMany({ where: { paymentId: id } });
      expect(event.type).toBe("payment.refunded");
      expect(JSON.parse(event.payload!).data).toMatchObject({
        status: "refunded",
        refundAmount: PAYMENT_PARAMS.amount - PAYMENT_PARAMS.fee - 60_000,
      });
    });
  }

  const terms = (row: PaymentTerms) =>
    Object.fromEntries(
      ["id", ...PAYMENT_TERMS_FIELDS].map((f) => [f, row[f as "id"]])
    ) as unknown as PaymentTerms;

  /** Items on an existing row: the app never changes them, so past the app's client. */
  async function giveItems(id: string, items: object[]) {
    const { rawDb } = await import("@/db");
    const { merchantPubkey } = await rawDb.payment.findUniqueOrThrow({ where: { id } });
    const stored = sealValue(JSON.stringify(items), ["payment", merchantPubkey, id, "items"]);
    const row = await db.payment.findUniqueOrThrow({ where: { id } });
    const termsMac = paymentTermsMac({ ...terms(row), items: JSON.stringify(items) });
    await rawDb.payment.update({ where: { id }, data: { items: stored, termsMac } });
  }

  it("records which items a partial refund gave back when the offer's breakdown adds up", async () => {
    const buyerLeg = 30_000;
    const merchantShare = PAYMENT_PARAMS.amount - PAYMENT_PARAMS.fee - buyerLeg;
    const items = [
      { name: "Coffee", unitPrice: buyerLeg, quantity: 1 },
      { name: "Croissant", unitPrice: PAYMENT_PARAMS.amount - buyerLeg, quantity: 1 },
    ];
    const offer = (breakdown: unknown) =>
      JSON.stringify({ ...JSON.parse(OFFER), merchantShare, items: breakdown });

    const good = await partiallyRefunded("open", merchantShare);
    await giveItems(good.id, items);
    await db.payment.update({
      where: { id: good.id },
      data: { merchantRefundOffer: offer([{ index: 0, amount: buyerLeg }]) },
    });
    await sync.syncPayment(good.id);
    expect(await row(good.id)).toMatchObject({
      status: "refunded",
      refundedAmount: BigInt(buyerLeg),
      refundedItems: JSON.stringify([{ index: 0, amount: buyerLeg }]),
    });
    const [event] = await db.webhookEvent.findMany({ where: { paymentId: good.id } });
    expect(JSON.parse(event.payload!).data).toMatchObject({
      items,
      refundedItems: [{ index: 0, amount: buyerLeg }],
    });

    // A breakdown that does not sum to the buyer's leg is not recorded.
    const bad = await partiallyRefunded("open", merchantShare);
    await giveItems(bad.id, items);
    await db.payment.update({
      where: { id: bad.id },
      data: { merchantRefundOffer: offer([{ index: 0, amount: buyerLeg - 1 }]) },
    });
    await sync.syncPayment(bad.id);
    expect(await row(bad.id)).toMatchObject({ status: "refunded", refundedItems: null });
  });

  it("a full refund of a payment with items records every line", async () => {
    const f = fixture("open.refund");
    const id = await fromFixture(f, "paid");
    const items = [{ name: "Coffee", unitPrice: f.coin.value, quantity: 1 }];
    await giveItems(id, items);
    onChain(f);
    await sync.syncPayment(id);
    expect(await row(id)).toMatchObject({
      status: "refunded",
      refundedItems: JSON.stringify([{ index: 0, amount: f.coin.value }]),
    });
  });

  // A euro payment of the same sats: €50.00, lines in cents.
  const LINES = [
    { name: "Coffee", unitPrice: 2_000, quantity: 1 },
    { name: "Cake", unitPrice: 3_000, quantity: 1 },
  ];
  async function makePriced(id: string) {
    const { rawDb } = await import("@/db");
    const { paymentQuoteMac } = await import("@/lib/crypto/payment-seal");
    const row = await db.payment.findUniqueOrThrow({ where: { id } });
    const termsMac = paymentTermsMac({ ...terms(row), currency: "EUR", priceValue: 5_000 });
    const quoteMac = paymentQuoteMac({ id, amount: row.amount!, fee: row.fee!, rate: "r" });
    await rawDb.payment.update({
      where: { id },
      data: { currency: "EUR", priceValue: 5_000, rate: "r", quoteMac, termsMac },
    });
    await giveItems(id, LINES);
  }

  /** €20.00 of the €50.00: 40,000 of the 100,000 sats. */
  async function pricedOffer(breakdown: unknown) {
    const merchantShare = PAYMENT_PARAMS.amount - PAYMENT_PARAMS.fee - 40_000;
    const made = await partiallyRefunded("open", merchantShare);
    await makePriced(made.id);
    await db.payment.update({
      where: { id: made.id },
      data: {
        merchantRefundOffer: JSON.stringify({
          ...JSON.parse(OFFER),
          merchantShare,
          items: breakdown,
        }),
      },
    });
    await sync.syncPayment(made.id);
    return made.id;
  }

  it("records a priced payment's lines in cents when they are the buyer's sats", async () => {
    const id = await pricedOffer([{ index: 0, value: 2_000 }]);
    expect(await row(id)).toMatchObject({
      status: "refunded",
      refundedAmount: BigInt(40_000),
      refundedItems: JSON.stringify([{ index: 0, value: 2_000 }]),
    });
    const [event] = await db.webhookEvent.findMany({ where: { paymentId: id } });
    expect(JSON.parse(event.payload!).data).toMatchObject({
      refundedItems: [{ index: 0, value: 2_000 }],
    });
  });

  it("records the refund without a breakdown that is wrong, whatever is wrong with it", async () => {
    for (const bad of [
      [{ index: 0, value: 1_999 }],
      [{ index: 0, amount: 40_000 }],
      [
        { index: 0, value: 1_000 },
        { index: 1, amount: 1_000 },
      ],
      "nonsense",
      [null],
    ]) {
      const id = await pricedOffer(bad);
      expect(await row(id), JSON.stringify(bad)).toMatchObject({
        status: "refunded",
        refundedAmount: BigInt(40_000),
        refundedItems: null,
      });
    }
  });

  it("a full refund of a priced payment records every line in cents", async () => {
    const f = fixture("open.refund");
    const id = await fromFixture(f, "paid");
    await makePriced(id);
    onChain(f);
    await sync.syncPayment(id);
    expect(await row(id)).toMatchObject({
      status: "refunded",
      refundedItems: JSON.stringify([
        { index: 0, value: 2_000 },
        { index: 1, value: 3_000 },
      ]),
    });
  });

  it("a full refund records the whole coin as refunded", async () => {
    const f = fixture("open.refund");
    const id = await fromFixture(f, "paid");
    onChain(f);
    await sync.syncPayment(id);
    expect(await row(id)).toMatchObject({
      status: "refunded",
      refundedAmount: BigInt(f.coin.value),
    });
    const [event] = await db.webhookEvent.findMany({ where: { paymentId: id } });
    expect(JSON.parse(event.payload!).data.refundAmount).toBe(f.coin.value);
  });

  it("a payment settled by another function has no refunded amount", async () => {
    const f = fixture("open.claim");
    const id = await fromFixture(f, "paid");
    onChain(f);
    await sync.syncPayment(id);
    expect(await row(id)).toMatchObject({ status: "released", refundedAmount: null });
    const [event] = await db.webhookEvent.findMany({ where: { paymentId: id } });
    expect(JSON.parse(event.payload!).data.refundAmount).toBeNull();
  });

  it("drops the merchant's offer when the coin is disputed or renewed (it signed the old coin)", async () => {
    const dispute = fixture("open.dispute");
    const id = await fromFixture(dispute, "paid");
    await db.payment.update({ where: { id }, data: { merchantRefundOffer: OFFER } });
    onChain(dispute);
    await sync.syncPayment(id);
    expect(await row(id)).toMatchObject({ status: "disputed", merchantRefundOffer: null });
  });
});

describe("what a late payment was worth", () => {
  const RATE = { fixedAt: 1_800_000_000, quotes: [testQuote("BTC/USD", 1_800_000_000)] };
  const AFTER_DEADLINE = () => ({ expiresAt: new Date(Date.now() - 60 * MINUTE) });

  beforeEach(() => {
    fixRate.mockReset().mockResolvedValue(RATE);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  /** The row priced in `currency`, sealed as its creation and registration would have. */
  async function price(id: string, currency = "USD") {
    const { rawDb } = await import("@/db");
    const { paymentQuoteMac } = await import("@/lib/crypto/payment-seal");
    const stored = await db.payment.findUniqueOrThrow({ where: { id } });
    const terms = Object.fromEntries(
      ["id", ...PAYMENT_TERMS_FIELDS].map((f) => [f, stored[f as "id"]])
    ) as unknown as PaymentTerms;
    const termsMac = paymentTermsMac({ ...terms, currency, priceValue: 5_000 });
    const quoteMac = paymentQuoteMac({ id, amount: stored.amount!, fee: stored.fee!, rate: "r" });
    await rawDb.payment.update({
      where: { id },
      data: { currency, priceValue: 5_000, rate: "r", quoteMac, termsMac },
    });
  }

  /** A priced payment whose coin arrived after the pay deadline, not yet seen. */
  async function lateCoin(currency = "USD", extra: Record<string, unknown> = AFTER_DEADLINE()) {
    const p = await registered("awaiting_payment", extra);
    await price(p.id, currency);
    // Each payment its own coin: they share a script.
    return p;
  }

  const paidLate = async (currency = "USD") => {
    const p = await lateCoin(currency);
    coin(p.openScript, 100_000);
    await sync.syncPayment(p.id);
    expect(await row(p.id)).toMatchObject({ status: "paid", flags: "late" });
    return p.id;
  };

  const record = (ids: string[], ms = 5_000) => late.recordLateRates(ids, Date.now() + ms);

  let late: typeof import("@/lib/backend/late-rate");
  beforeAll(async () => {
    late = await import("@/lib/backend/late-rate");
  });

  it("stores the rate once, never over it, without moving updatedAt", async () => {
    const id = await paidLate();
    const { updatedAt } = await row(id);
    await record([id]);
    expect(await row(id)).toMatchObject({ lateRate: JSON.stringify(RATE), updatedAt });

    fixRate.mockResolvedValue({ ...RATE, fixedAt: RATE.fixedAt + 1 });
    await record([id]);
    expect((await row(id)).lateRate).toBe(JSON.stringify(RATE));
    expect(fixRate).toHaveBeenCalledTimes(1);
  });

  it("is what the tick does for the late payments it finds, one read per currency", async () => {
    const first = await lateCoin("USD");
    coin(first.openScript, 100_000);
    await tick.runTick(new Date());
    expect((await row(first.id)).lateRate).toBe(JSON.stringify(RATE));
    expect(fixRate).toHaveBeenCalledExactlyOnceWith("USD");

    // Seen by another path (the public sync, the renewal job): the next tick takes them.
    await db.payment.deleteMany();
    chain.coins = [];
    const ids = [await paidLate("EUR")];
    const second = await db.payment.findUniqueOrThrow({ where: { id: ids[0] } });
    expect(second.lateRate).toBeNull();
    fixRate.mockClear();
    await tick.runTick(new Date());
    expect((await row(ids[0])).lateRate).toBe(JSON.stringify(RATE));
    expect(fixRate).toHaveBeenCalledExactlyOnceWith("EUR");
  });

  it("leaves a payment detected too long ago: its value then is no longer to be had", async () => {
    const id = await paidLate();
    await tick.runTick(new Date(Date.now() + late.LATE_RATE_WINDOW_MS + MINUTE));
    expect((await row(id)).lateRate).toBeNull();
    expect(fixRate).not.toHaveBeenCalled();
  });

  it("never reads the oracle for a sats payment or one paid in time", async () => {
    const sats = await registered("awaiting_payment", AFTER_DEADLINE());
    coin(sats.openScript, 100_000);
    await sync.syncPayment(sats.id);
    expect((await row(sats.id)).flags).toBe("late");
    await record([sats.id]);
    await db.payment.deleteMany();
    chain.coins = [];

    const onTime = await lateCoin("USD", {});
    coin(onTime.openScript, 100_000);
    await tick.runTick(new Date());
    expect((await row(onTime.id)).status).toBe("paid");
    await record([onTime.id]);
    expect(fixRate).not.toHaveBeenCalled();
  });

  it.each([
    ["down", () => Promise.reject(new Error("The exchange rate is unavailable"))],
    ["hung", () => new Promise(() => {})],
  ])(
    "leaves status, event and flag as they are with the oracle %s",
    async (_, oracle) => {
      fixRate.mockImplementation(oracle);
      const p = await lateCoin();
      coin(p.openScript, 100_000);
      const report = await tick.runTick(new Date());
      expect(report.transitions).toEqual([expect.objectContaining({ to: "paid" })]);
      expect(await row(p.id)).toMatchObject({ status: "paid", flags: "late", lateRate: null });
      const [event] = await db.webhookEvent.findMany({ where: { paymentId: p.id } });
      expect(event.type).toBe("payment.paid");
      expect(JSON.parse(event.payload!).data.flags).toEqual(["late"]);
    },
    15_000
  );

  it("gives up at its deadline and never throws", async () => {
    const id = await paidLate();
    fixRate.mockImplementation(() => new Promise(() => {}));
    const start = Date.now();
    await expect(record([id], 100)).resolves.toBeUndefined();
    expect(Date.now() - start).toBeLessThan(2_000);
    vi.spyOn(db.payment, "findMany").mockRejectedValueOnce(new Error("the database is gone"));
    await expect(record([id])).resolves.toBeUndefined();
  });

  it("keeps the other currency's rate when one cannot be read, and logs the failure", async () => {
    const usd = await registered("paid", { flags: "late" });
    await price(usd.id, "USD");
    const eur = await registered("paid", { flags: "late" });
    await price(eur.id, "EUR");
    fixRate.mockImplementation(async (currency) => {
      if (currency === "USD") throw new Error("no dollar quote");
      await new Promise((resolve) => setTimeout(resolve, 200));
      return RATE;
    });
    await record([usd.id, eur.id]);
    expect((await row(usd.id)).lateRate).toBeNull();
    expect((await row(eur.id)).lateRate).toBe(JSON.stringify(RATE));
    expect(console.warn).toHaveBeenCalledWith("[late rate] not recorded:", "no dollar quote");
  });

  it("says so when the selection runs out of time", async () => {
    vi.spyOn(db.payment, "findMany").mockReturnValueOnce(new Promise(() => {}) as never);
    await expect(late.recordDueLateRates(new Date(), 100)).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith(
      "[late rate] not recorded:",
      "the selection ran out of time"
    );
    expect(fixRate).not.toHaveBeenCalled();
  });

  it("shows the merchant's detail the rate, and the public API nothing of it", async () => {
    const id = await paidLate();
    await record([id]);
    expect((await queries.getMerchantPaymentDetail(merchantPubkey, id))?.lateRate).toEqual(RATE);
    expect(await queries.getPaymentForMerchant(merchantPubkey, id)).not.toHaveProperty("lateRate");
    await db.payment.update({ where: { id }, data: { lateRate: "not a rate" } });
    expect((await queries.getMerchantPaymentDetail(merchantPubkey, id))?.lateRate).toBeNull();
  });
});
