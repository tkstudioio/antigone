import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import { testKey } from "@/test/sign-request";

// The selection of the periodic jobs, on watch lists of thousands of payments. No indexer: a run is
// `watchPage` followed by the stamps the sync writes.
type Db = typeof import("@/db").db;
let db: Db;
let lists: typeof import("./watch-list");

beforeAll(async () => {
  ({ db } = await import("@/db"));
  lists = await import("./watch-list");
});
beforeEach(async () => {
  await db.payment.deleteMany();
  seq = 0;
});
afterAll(async () => {
  await db.payment.deleteMany();
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = new Date("2026-12-27T12:00:00.000Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
let seq = 0;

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

type Extra = Partial<Prisma.PaymentCreateManyInput>;
/** `count` payments of `merchantPubkey`, read and taken by the tick 15 minutes ago. */
async function payments(merchantPubkey: string, count: number, extra: Extra = {}) {
  const data = Array.from({ length: count }, (): Prisma.PaymentCreateManyInput => {
    const id = `pay_${(++seq).toString(16).padStart(32, "0")}`;
    return {
      id,
      merchantPubkey,
      nonce: "00",
      amount: 1_000,
      fee: 330,
      feeBps: 100,
      description: "x",
      artifact: "",
      disputedArtifact: "",
      contractAddress: "tark1x",
      claimAt: at(5 * DAY),
      arbitrateBy: at(8 * DAY),
      expiresAt: at(-DAY),
      lastSyncedAt: at(-15 * MINUTE),
      watchedAt: at(-15 * MINUTE),
      ...extra,
    };
  });
  await db.payment.createMany({ data });
  return data.map((d) => d.id);
}
const COIN: Extra = { status: "paid", coinOutpoint: "aa:0", vtxoExpiresAt: at(6 * DAY) };
const NEVER: Extra = { lastSyncedAt: null, watchedAt: null };

/** The kinds of the page's payments. */
const tiers = async (limit?: number) =>
  Object.fromEntries((await lists.watchPage(NOW, limit)).items.map((i) => [i.id, i.tier]));

describe("watchPage", () => {
  it("tells money due now from money, checkouts and the tail, and leaves out the rest", async () => {
    const m = await merchant();
    const one = async (extra: Extra) => (await payments(m, 1, extra))[0];
    const expected = {
      [await one({ ...COIN, claimAt: at(-1) })]: "due",
      [await one({ ...COIN, status: "disputed", arbitrateBy: at(-1) })]: "due",
      [await one({ ...COIN, coinDueAt: at(-1) })]: "due",
      [await one({ ...COIN, ...NEVER })]: "due",
      [await one({ status: "released", extraCoins: "[]", claimAt: at(-1) })]: "due",
      [await one({ status: "resolved", disputedExtras: "[]", arbitrateBy: at(-1) })]: "due",
      [await one({ status: "paid", disputedExtras: "[]", arbitrateBy: at(-1) })]: "due",
      [await one({ status: "released", disputedExtras: "[]", coinDueAt: at(-1) })]: "due",
      // Nothing to do with a disputed coin between T and T2.
      [await one({ status: "released", disputedExtras: "[]", claimAt: at(-1) })]: "money",
      [await one({ ...COIN, coinDueAt: at(DAY) })]: "money",
      [await one({ ...COIN, status: "disputed", claimAt: at(-1) })]: "money",
      [await one({ ...COIN, status: "expired", arbitrateBy: at(-1), claimAt: null })]: "money",
      [await one({ status: "awaiting_payment" })]: "waiting",
      [await one({ status: "expired", coinDueAt: at(-DAY) })]: "waiting",
      // Past its arbitrateBy too, as long as there is something to bounce.
      [await one({ status: "expired", coinDueAt: at(-DAY), arbitrateBy: at(-1) })]: "waiting",
      [await one({ status: "expired", lastSyncedAt: at(-lists.TAIL_INTERVAL_MS) })]: "tail",
      // Kept fresh by public syncs: the tick still looks.
      [await one({ status: "expired", watchedAt: at(-lists.TAIL_INTERVAL_MS) })]: "tail",
      // Its deadline has just passed: most late coins come soon.
      [await one({ status: "expired", expiresAt: at(-HOUR) })]: "tail",
      // The last look before it leaves the list.
      [await one({ status: "expired", arbitrateBy: at(30 * MINUTE), lastSyncedAt: at(-HOUR) })]:
        "tail",
    };
    await one({ status: "expired" }); // read lately
    await one({ status: "expired", arbitrateBy: at(30 * MINUTE), lastSyncedAt: at(-MINUTE) });
    await one({ status: "expired", arbitrateBy: at(-1), ...NEVER }); // off the list
    await one({ status: "released", coinOutpoint: "aa:0", ...NEVER });
    await one({ status: "created", contractAddress: null, ...NEVER });
    expect(await tiers()).toEqual(expected);
    expect((await lists.watchPage(NOW)).due).toBe(Object.keys(expected).length);
    // On the list: those, and the two of the tail read lately.
    expect(await lists.reviewWatchList(NOW, "test")).toBe(Object.keys(expected).length + 2);
  });

  it("takes a bounded page of thousands, money first, every kind served", async () => {
    const [m, attacker] = [await merchant(), await merchant()];
    const due = await payments(m, 30, { ...COIN, claimAt: at(-1) });
    const money = await payments(m, 40, COIN);
    await payments(attacker, 6_000, { status: "awaiting_payment", ...NEVER });
    await payments(attacker, 6_000, { status: "expired", ...NEVER });
    const page = await lists.watchPage(NOW);
    expect(page.items).toHaveLength(lists.TICK_PAGE);
    expect(page.due).toBe(12_070);
    expect(page.items.slice(0, 70).map((i) => i.id)).toEqual([...due, ...money]);
    const count = (tier: string) => page.items.filter((i) => i.tier === tier).length;
    expect(count("waiting")).toBeGreaterThan(900);
    expect(count("tail")).toBeGreaterThan(900);
  }, 60_000);

  it("a flood of money due does not keep the other kinds out", async () => {
    const [m, attacker] = [await merchant(), await merchant()];
    await payments(attacker, 4_000, { ...COIN, claimAt: at(-1), ...NEVER });
    const [money] = await payments(m, 1, COIN);
    const [checkout] = await payments(m, 1, { status: "awaiting_payment" });
    const ids = (await lists.watchPage(NOW)).items.map((i) => i.id);
    expect(ids.indexOf(money)).toBe(75);
    expect(ids.indexOf(checkout)).toBe(76);
  }, 60_000);

  it("one merchant's older backlog does not hold back the others", async () => {
    const [attacker, m] = [await merchant(), await merchant()];
    await payments(attacker, 5_000, { ...COIN, watchedAt: at(-DAY) });
    const others = await payments(m, 20, COIN);
    const ids = (await lists.watchPage(NOW)).items.map((i) => i.id);
    // Two merchants taking turns, and as many places again by waiting time alone.
    for (const id of others) {
      expect(ids.indexOf(id)).toBeGreaterThanOrEqual(0);
      expect(ids.indexOf(id)).toBeLessThan(4 * others.length);
    }
  }, 60_000);

  it("covers a backlog of thousands across runs, while new checkouts keep arriving", async () => {
    const [m, attacker] = [await merchant(), await merchant()];
    const backlog = new Set(await payments(m, 5_000, { status: "awaiting_payment", ...NEVER }));
    let runs = 0;
    while (backlog.size > 0 && runs < 20) {
      const now = at(runs * 15 * MINUTE);
      const { items } = await lists.watchPage(now);
      const ids = items.map((i) => i.id);
      await lists.takeTurn(ids, now);
      await lists.stampSynced(ids, now);
      for (const id of ids) backlog.delete(id);
      runs++;
      // More than half a page of new ones after every run, from a merchant with no backlog.
      await payments(attacker, 1_200, { status: "awaiting_payment", ...NEVER, expiresAt: now });
    }
    // Half of every page goes by waiting time alone: 5,000 / 1,000.
    expect(runs).toBeLessThanOrEqual(5);
  }, 120_000);

  it("a payment that fails on every run does not come first again", async () => {
    const m = await merchant();
    const [stuck] = await payments(m, 1, { ...COIN, ...NEVER, claimAt: at(-1) });
    const others = await payments(m, 5, { ...COIN, claimAt: at(-1) });
    expect((await lists.watchPage(NOW, 1)).items[0].id).toBe(stuck);
    await lists.takeTurn([stuck], NOW); // taken, never read
    expect(others).toContain((await lists.watchPage(NOW, 1)).items[0].id);
  });
});

describe("renewalPage", () => {
  it("has every coin in its window, whatever the tick's queue, and no other", async () => {
    const [attacker, m] = [await merchant(), await merchant()];
    await payments(attacker, 6_000, { ...COIN, ...NEVER, vtxoExpiresAt: at(3 * DAY) });
    await payments(attacker, 6_000, { status: "awaiting_payment", ...NEVER });
    // Read by the tick a moment ago: by the recorded window, by an extra coin's, by its own expiry.
    const fresh: Extra = { lastSyncedAt: NOW, watchedAt: NOW };
    const byWindow = await payments(m, 1_500, {
      ...COIN,
      ...fresh,
      vtxoExpiresAt: at(20 * HOUR),
      coinDueAt: at(-4 * HOUR),
    });
    const byExtra = await payments(m, 1, {
      status: "released",
      ...fresh,
      extraCoins: "[]",
      coinDueAt: at(-5 * HOUR),
    });
    const byDisputed = await payments(m, 1, {
      status: "resolved",
      ...fresh,
      disputedExtras: "[]",
      coinDueAt: at(-6 * HOUR),
    });
    const byExpiry = await payments(m, 1, { ...COIN, ...fresh, vtxoExpiresAt: at(2 * HOUR) });
    await payments(m, 1, { ...COIN, ...fresh, coinDueAt: at(HOUR) });
    await payments(m, 1, { status: "released", ...fresh, coinDueAt: at(-HOUR) }); // settled

    const page = await lists.renewalPage(NOW);
    const due = page.items.filter((i) => i.tier === "due").map((i) => i.id);
    expect(new Set(due)).toEqual(new Set([...byWindow, ...byExtra, ...byDisputed, ...byExpiry]));
    expect(due[0]).toBe(byExpiry[0]);
    expect(due[1]).toBe(byDisputed[0]);
    expect(due[2]).toBe(byExtra[0]);
    // Then money nobody has read, a bounded number.
    const stale = page.items.slice(due.length);
    expect(stale).toHaveLength(lists.RENEWAL_BACKSTOP);
    expect(page.due).toBe(due.length + 6_000);
  }, 60_000);

  it("beyond the page, no number of merchants with many coins keeps another's out", async () => {
    // Ten throwaway merchants, each with a batch expiring just before the victim's.
    for (let i = 0; i < 10; i++) {
      await payments(await merchant(), 100, { ...COIN, coinDueAt: at(-2 * HOUR) });
    }
    const m = await merchant();
    const [soon] = await payments(m, 1, { ...COIN, coinDueAt: at(-HOUR) });
    const [overdue] = await payments(m, 1, { ...COIN, coinDueAt: at(-13 * HOUR) });
    const ids = (await lists.renewalPage(NOW, { due: 100 })).items.map((i) => i.id);
    expect(ids[0]).toBe(overdue);
    expect(ids.indexOf(soon)).toBeGreaterThan(0);
    expect(ids.indexOf(soon)).toBeLessThanOrEqual(41);
  });

  it("payments that can never be read do not hold the places of the money not read", async () => {
    const m = await merchant();
    await payments(m, 30, { ...COIN, lastSyncedAt: null, readFailures: 9 });
    const others = await payments(m, 5, { ...COIN, lastSyncedAt: at(-3 * HOUR) });
    const page = async () =>
      (await lists.renewalPage(NOW, { backstop: 10 })).items.map((i) => i.id);
    const [a, b] = [await page(), await page()];
    expect(a.slice(0, 5)).toEqual(others);
    // The rest of the places go round.
    expect(a.slice(5)).not.toEqual(b.slice(5));
  });
});

describe("the size of the queries", () => {
  it("selects from 20,000 watched payments in a fraction of the budget", async () => {
    const m = await merchant();
    for (let i = 0; i < 4; i++) {
      await payments(m, 5_000, { status: i % 2 ? "expired" : "awaiting_payment", ...NEVER });
    }
    const started = Date.now();
    await lists.watchPage(NOW);
    await lists.renewalPage(NOW);
    await lists.reviewWatchList(NOW, "test");
    const ms = Date.now() - started;
    console.info(`[watch-list] three selections over 20,000 payments: ${ms} ms`);
    expect(ms).toBeLessThan(5_000);
  }, 120_000);
});
