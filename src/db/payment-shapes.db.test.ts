import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import {
  PaymentAlteredError,
  assertPaymentTerms,
  paymentQuoteMac,
} from "@/lib/crypto/payment-seal";
import { testKey } from "@/test/sign-request";

// The two shapes a payment row may have (sats, or priced in a currency), held by the database, and what
// the client lets registration write (docs/data.md#sealed-payments).

let db: typeof import("@/db").db;
let rawDb: typeof import("@/db").rawDb;
const { pubkey } = testKey();
const made: string[] = [];

const SATS = { amount: 1000, fee: 330, currency: null, priceValue: null };
const PRICED = { amount: null, fee: null, currency: "EUR", priceValue: 5000 };

function row(shape: Partial<Prisma.PaymentUncheckedCreateInput>) {
  const id = `pay_shape_${made.length}`;
  made.push(id);
  return {
    id,
    merchantPubkey: pubkey,
    nonce: "00".repeat(32),
    feeBps: 100,
    description: "Two coffees",
    artifact: "{}",
    disputedArtifact: "{}",
    expiresAt: new Date(),
    ...SATS,
    ...shape,
  };
}

/** What registration writes, with the seal of exactly these values. */
function registration(id: string) {
  const quote = { id, amount: 110800, fee: 2770, rate: '{"fixedAt":1}' };
  const { amount, fee, rate } = quote;
  return { amount, fee, rate, quoteMac: paymentQuoteMac(quote) };
}

beforeAll(async () => {
  ({ db, rawDb } = await import("@/db"));
  await db.account.create({ data: { pubkey, username: "shapes" } });
  const action = await db.signedAction.create({
    data: {
      pubkey,
      method: "PUT",
      path: "/api/merchant/settings",
      ts: BigInt(Date.now()),
      nonce: crypto.randomUUID(),
      bodySha256: "00",
      signature: "00",
    },
  });
  await db.merchant.create({
    data: { pubkey, displayName: "Shop", payoutAddress: "tark1x", settingsActionId: action.id },
  });
});
afterAll(async () => {
  await rawDb.payment.deleteMany({ where: { merchantPubkey: pubkey } });
});

describe("the shapes of a payment", () => {
  it("are sats, priced, and priced with everything registration fixes", async () => {
    const sats = await db.payment.create({ data: row(SATS) });
    expect(sats).toMatchObject({ ...SATS, rate: null, lateRate: null, quoteMac: null });
    for (const currency of ["USD", "EUR"]) {
      await db.payment.create({ data: row({ ...PRICED, currency }) });
    }
    const data = row(PRICED);
    await db.payment.create({ data: { ...data, ...registration(data.id) } });
  });

  it("and nothing in between", async () => {
    const full = { amount: 1, fee: 1, rate: "r", quoteMac: "m" };
    const mixed: [string, Partial<Prisma.PaymentUncheckedCreateInput>][] = [
      ["sats without amount", { amount: null }],
      ["sats without fee", { fee: null }],
      ["sats with nothing", { amount: null, fee: null }],
      ["a price without currency", { priceValue: 5000 }],
      ["a currency without price", { ...PRICED, priceValue: null }],
      ["another currency", { ...PRICED, currency: "GBP" }],
      ["an empty currency", { ...PRICED, currency: "" }],
      ...(["amount", "fee", "rate", "quoteMac"] as const).flatMap(
        (field): [string, Partial<Prisma.PaymentUncheckedCreateInput>][] => [
          [`priced with ${field} only`, { ...PRICED, [field]: full[field] }],
          [`priced without ${field}`, { ...PRICED, ...full, [field]: null }],
        ]
      ),
    ];
    for (const [what, shape] of mixed) {
      await expect(rawDb.payment.create({ data: row(shape) }), what).rejects.toThrow(
        /payment_price_shape/
      );
    }
  });
});

describe("registering a priced payment", () => {
  const unregistered = { status: "created", currency: { not: null } } as const;

  it("writes the sats and the rate once, and both seals hold", async () => {
    const data = row(PRICED);
    await db.payment.create({ data });
    const written = registration(data.id);
    const where = { id: data.id, ...unregistered };
    const update = { ...written, status: "awaiting_payment" as const };
    expect(await db.payment.updateMany({ where, data: update })).toEqual({ count: 1 });
    expect(await db.payment.updateMany({ where, data: update })).toEqual({ count: 0 });
    const stored = await db.payment.findUniqueOrThrow({ where: { id: data.id } });
    expect(stored).toMatchObject(written);
    expect(() => assertPaymentTerms(stored)).not.toThrow();
  });

  it("cannot be emptied afterwards: the row shows it registered", async () => {
    const data = row(PRICED);
    await db.payment.create({ data });
    await db.payment.updateMany({
      where: { id: data.id, ...unregistered },
      data: {
        ...registration(data.id),
        status: "awaiting_payment",
        buyerPubkey: testKey().pubkey,
        contractAddress: "tark1x",
      },
    });
    // The database takes it: none of the four is a shape of its own.
    await rawDb.payment.update({
      where: { id: data.id },
      data: { amount: null, fee: null, rate: null, quoteMac: null },
    });
    const stored = await db.payment.findUniqueOrThrow({ where: { id: data.id } });
    expect(() => assertPaymentTerms(stored)).toThrow(PaymentAlteredError);
  });

  it("matches no sats payment, and is refused without its conditions", async () => {
    const data = row(SATS);
    await db.payment.create({ data });
    const where = { id: data.id, ...unregistered };
    const update = { ...registration(data.id), status: "awaiting_payment" as const };
    expect(await db.payment.updateMany({ where, data: update })).toEqual({ count: 0 });
    await expect(
      db.payment.updateMany({ where: { id: data.id }, data: { amount: 1 } })
    ).rejects.toThrow(/frozen/);
    await expect(
      db.payment.updateMany({
        where: { id: data.id },
        data: { ...registration(data.id), status: "awaiting_payment" },
      })
    ).rejects.toThrow(/frozen/);
    const stored = await db.payment.findUniqueOrThrow({ where: { id: data.id } });
    expect(stored).toMatchObject({ ...SATS, rate: null });
    expect(() => assertPaymentTerms(stored)).not.toThrow();
  });
});

describe("a priced link nobody opened", () => {
  it("expires with its event, which has no sats", async () => {
    const data = row({ ...PRICED, expiresAt: new Date(Date.now() - 60_000) });
    await db.payment.create({ data });
    const { expireStale } = await import("@/lib/tick");
    const won = await expireStale(new Date(), { deadline: Date.now() + 10_000, limit: 1000 });
    expect(won.map((t) => t.paymentId)).toContain(data.id);
    const event = await db.webhookEvent.findFirstOrThrow({ where: { paymentId: data.id } });
    expect(event.type).toBe("payment.expired");
    expect(JSON.parse(event.payload!).data).toMatchObject({ amount: null, fee: null });
  });
});
