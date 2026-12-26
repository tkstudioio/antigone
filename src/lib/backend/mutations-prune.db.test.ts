import { beforeAll, beforeEach, describe, expect, it } from "vitest";

type Db = typeof import("@/db").db;
let db: Db;
let prune: typeof import("./mutations-prune");
let GET: typeof import("@/app/api/internal/prune/route").GET;

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date();
const OLD = new Date(NOW.getTime() - 200 * DAY);

beforeAll(async () => {
  process.env.CRON_SECRET = "prune-test-secret-0123456789";
  ({ db } = await import("@/db"));
  prune = await import("./mutations-prune");
  ({ GET } = await import("@/app/api/internal/prune/route"));
});

beforeEach(async () => {
  await db.challenge.deleteMany();
  await db.rateLimit.deleteMany();
});

let n = 0;
async function action(path: string, createdAt = OLD, method = "POST") {
  const nonce = `prune-${Date.now()}-${++n}`;
  const row = await db.signedAction.create({
    data: {
      pubkey: "02" + "11".repeat(32),
      method,
      path,
      ts: BigInt(createdAt.getTime()),
      nonce,
      bodySha256: "00".repeat(32),
      signature: "00",
      createdAt,
    },
    select: { id: true },
  });
  return row.id;
}

const exists = async (id: number) => (await db.signedAction.count({ where: { id } })) === 1;

describe("pruneSignedActions", () => {
  it("removes only old unreferenced rows of the listed paths", async () => {
    const pruned = [
      await action("/api/merchant/payments/read"),
      await action("/api/merchant/api-keys"),
      await action("/api/merchant/api-keys/3/revoke"),
      await action("/api/pay/pay_1/contract"),
      await action("/api/admin/merchants/02ab/suspend"),
    ];
    const kept = [
      await action("/api/merchant/payments/read", new Date(NOW.getTime() - 10 * DAY)),
      await action("/api/merchant/settings", OLD, "PUT"),
      await action("/api/admin/settings", OLD, "PUT"),
      await action("/api/pay/pay_1/release"),
      await action("/api/merchant/payments/pay_1/refund-offer"),
      await action("/api/merchant/payments"),
      await action("/api/something/new"),
    ];
    expect(await prune.pruneSignedActions(NOW, 100)).toBe(pruned.length);
    for (const id of pruned) expect(await exists(id)).toBe(false);
    for (const id of kept) expect(await exists(id)).toBe(true);
  });

  it("keeps a row something refers to, whatever its path", async () => {
    // Referenced by a fee setting, although its path is prunable: the reference must win.
    const id = await action("/api/merchant/api-keys");
    await db.setting.upsert({
      where: { id: 1 },
      create: { id: 1, feeBps: 100, feeAddressActionId: id },
      update: { feeAddressActionId: id },
    });
    await prune.pruneSignedActions(NOW, 100);
    expect(await exists(id)).toBe(true);
    expect((await db.setting.findUniqueOrThrow({ where: { id: 1 } })).feeAddressActionId).toBe(id);
    await db.setting.delete({ where: { id: 1 } });
  });

  it("checks every foreign key to signed_action", async () => {
    // A new relation must be added to the query's NOT EXISTS list, and here.
    const keys = await db.$queryRaw<{ ref: string }[]>`
      SELECT c.conrelid::regclass::text || '.' || a.attname AS ref
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      WHERE c.contype = 'f' AND c.confrelid = 'signed_action'::regclass`;
    expect(keys.map((k) => k.ref.replaceAll('"', "")).sort()).toEqual([
      "merchant.default_link_ttl_action_id",
      "merchant.settings_action_id",
      "merchant.webhook_action_id",
      "message.signed_action_id",
      "payment.buyer_action_id",
      "payment.dispute_action_id",
      "payment.fee_action_id",
      "payment.payout_action_id",
      "payment.verdict_action_id",
      "setting.fee_address_action_id",
    ]);
  });

  it("deletes at most `limit` rows a call", async () => {
    await prune.pruneSignedActions(NOW, 1000);
    for (let i = 0; i < 3; i++) await action("/api/merchant/webhook-secret");
    expect(await prune.pruneSignedActions(NOW, 2)).toBe(2);
    expect(await prune.pruneSignedActions(NOW, 2)).toBe(1);
  });
});

describe("GET /api/internal/prune", () => {
  const call = (authorization?: string) =>
    GET(
      new Request("http://localhost/api/internal/prune", {
        headers: authorization ? { authorization } : {},
      })
    );

  it("refuses a call without the cron secret", async () => {
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong-secret-0123456789")).status).toBe(401);
  });

  it("drops ended budgets and expired challenges, keeps live ones", async () => {
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 60_000);
    await db.rateLimit.createMany({
      data: [
        { key: "ended", count: 1, resetAt: past },
        { key: "live", count: 1, resetAt: future },
      ],
    });
    await db.challenge.createMany({
      data: [
        { nonce: "old", pubkey: "02", expiry: past },
        { nonce: "new", pubkey: "02", expiry: future },
      ],
    });
    const response = await call(`Bearer ${process.env.CRON_SECRET}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ rateLimits: 1, challenges: 1 });
    expect((await db.rateLimit.findMany()).map((r) => r.key)).toEqual(["live"]);
    expect((await db.challenge.findMany()).map((c) => c.nonce)).toEqual(["new"]);
  });
});
