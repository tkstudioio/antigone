import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "@/lib/config";
import { testKey } from "@/test/sign-request";

const DUST = 330;
vi.mock("@/lib/ark/operator", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ark/operator")>()),
  getOperatorInfo: vi.fn(async () => ({ dust: DUST })),
}));
const fiat = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/fiat-pricing", () => ({
  get FIAT_PRICING_ENABLED() {
    return fiat.on;
  },
}));
// The id of a real signed action row (the FK target), set in beforeAll.
const feeAction = vi.hoisted(() => ({ id: 0 }));
vi.mock("@/lib/backend/query-settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/backend/query-settings")>()),
  getFeeConfig: vi.fn(async () => ({
    feeBps: 250,
    feeAddress: "tark1fee",
    feeScript: "5120" + "ab".repeat(32),
    feeAddressActionId: feeAction.id,
  })),
}));

type Db = typeof import("@/db").db;
let db: Db;
let list: typeof import("@/app/api/v1/payments/route");
let one: typeof import("@/app/api/v1/payments/[id]/route");
let settings: typeof import("@/lib/backend/query-settings");
let createApiKey: typeof import("@/lib/backend/mutations-api-keys").createApiKey;

const BODY = {
  amount: 100_000,
  reference: "order-42",
  description: "Two coffees",
  successUrl: "https://shop.example/ok",
  cancelUrl: "https://shop.example/cancel",
};

beforeAll(async () => {
  ({ db } = await import("@/db"));
  list = await import("@/app/api/v1/payments/route");
  one = await import("@/app/api/v1/payments/[id]/route");
  settings = await import("@/lib/backend/query-settings");
  ({ createApiKey } = await import("@/lib/backend/mutations-api-keys"));
  feeAction.id = (
    await db.signedAction.create({
      data: {
        pubkey: testKey().pubkey,
        method: "PUT",
        path: "/api/admin/settings",
        ts: BigInt(Date.now()),
        nonce: crypto.randomUUID(),
        bodySha256: "00",
        body: "{}",
        signature: "00",
      },
    })
  ).id;
});

beforeEach(async () => {
  await db.payment.deleteMany();
});

async function merchant(opts: { settings?: boolean } = {}) {
  const { pubkey } = testKey();
  await db.account.create({ data: { pubkey, username: "merchant" } });
  if (opts.settings ?? true) {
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
      data: {
        pubkey,
        displayName: "Shop",
        payoutAddress: "tark1payout",
        settingsActionId: action.id,
      },
    });
  }
  const key = (await createApiKey(pubkey, "test"))!;
  return { pubkey, secret: key.secret, keyId: key.id };
}

function post(secret: string | null, body: unknown, headers: Record<string, string> = {}) {
  return list.POST(
    new Request("http://localhost/api/v1/payments", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(secret ? { authorization: `Bearer ${secret}` } : {}),
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );
}

function get(secret: string | null, id: string) {
  return one.GET(
    new Request(`http://localhost/api/v1/payments/${id}`, {
      headers: secret ? { authorization: `Bearer ${secret}` } : {},
    }),
    { params: Promise.resolve({ id }) }
  );
}

describe("POST /api/v1/payments: limits", () => {
  it("429 past the merchant's budget per minute, whatever the key, others unaffected", async () => {
    const { pubkey, secret } = await merchant();
    const second = (await createApiKey(pubkey, "second"))!;
    const other = await merchant();
    const limit = config.apiPaymentsPerMinute;
    config.apiPaymentsPerMinute = 2;
    try {
      expect((await post(secret, BODY)).status).toBe(201);
      expect((await post(second.secret, BODY)).status).toBe(201);
      const refused = await post(secret, BODY);
      expect(refused.status).toBe(429);
      expect((await refused.json()).error).toMatch(/too many payments/i);
      expect(await db.payment.count({ where: { merchantPubkey: pubkey } })).toBe(2);
      expect((await post(other.secret, BODY)).status).toBe(201);
    } finally {
      config.apiPaymentsPerMinute = limit;
    }
  });

  it("429 at the cap of open links; a replay still answers, a closed link frees a place", async () => {
    const { pubkey, secret } = await merchant();
    const cap = config.maxOpenPayments;
    config.maxOpenPayments = 2;
    try {
      const first = await post(secret, BODY, { "idempotency-key": "k1" });
      expect(first.status).toBe(201);
      expect((await post(secret, BODY)).status).toBe(201);
      const refused = await post(secret, BODY);
      expect(refused.status).toBe(429);
      expect((await refused.json()).error).toMatch(/2 open payment links/);
      expect((await post(secret, BODY, { "idempotency-key": "k1" })).status).toBe(200);

      await db.payment.updateMany({
        where: { id: (await first.json()).id },
        data: { status: "expired" },
      });
      expect((await post(secret, BODY)).status).toBe(201);
      expect(await db.payment.count({ where: { merchantPubkey: pubkey } })).toBe(3);
    } finally {
      config.maxOpenPayments = cap;
    }
  });
});

describe("POST /api/v1/payments", () => {
  it("201 with the documented shape", async () => {
    const { secret } = await merchant();
    const response = await post(secret, BODY);
    expect(response.status).toBe(201);
    const json = await response.json();
    expect(Object.keys(json).sort()).toEqual(
      [
        "amount",
        "checkoutUrl",
        "contractAddress",
        "expiresAt",
        "merchantPubkey",
        "extraCoins",
        "fee",
        "flags",
        "id",
        "items",
        "paidAmount",
        "paidAt",
        "price",
        "rate",
        "reference",
        "refundedAmount",
        "refundedItems",
        "settledAt",
        "status",
        "txids",
      ].sort()
    );
    expect(json).toMatchObject({ status: "created", amount: 100_000, fee: 2500 });
    expect(json.checkoutUrl).toMatch(new RegExp(`/pay/${json.id}#c=[0-9a-f]{32}\\.[0-9a-f]{32}$`));
  });

  it("401 without a key, with garbage and with a revoked key", async () => {
    const { secret, pubkey, keyId } = await merchant();
    expect((await post(null, BODY)).status).toBe(401);
    expect((await post("sk_nonsense", BODY)).status).toBe(401);
    await db.apiKey.update({ where: { id: keyId }, data: { revokedAt: new Date() } });
    const revoked = await post(secret, BODY);
    expect(revoked.status).toBe(401);
    expect(revoked.headers.get("www-authenticate")).toBe("Bearer");
    expect(await db.payment.count({ where: { merchantPubkey: pubkey } })).toBe(0);
  });

  it("403 for a merchant without settings", async () => {
    const { secret } = await merchant({ settings: false });
    const response = await post(secret, BODY);
    expect(response.status).toBe(403);
    expect((await response.json()).error).toMatch(/payout address/);
  });

  it("403 for a suspended merchant", async () => {
    const { secret, pubkey } = await merchant();
    await db.merchant.update({ where: { pubkey }, data: { suspendedAt: new Date() } });
    expect((await post(secret, BODY)).status).toBe(403);
  });

  it("422 when the merchant's share would be below dust, naming the minimum", async () => {
    const { secret } = await merchant();
    const response = await post(secret, { ...BODY, amount: 500 });
    expect(response.status).toBe(422);
    const json = await response.json();
    expect(json.minimum).toBeGreaterThan(660);
    expect(json.error).toContain(String(json.minimum));
  });

  it("422 for an invalid body and 400 for malformed JSON", async () => {
    const { secret } = await merchant();
    expect((await post(secret, { ...BODY, amount: 1.5 })).status).toBe(422);
    expect((await post(secret, { ...BODY, amount: 0 })).status).toBe(422);
    expect((await post(secret, { ...BODY, successUrl: "javascript:alert(1)" })).status).toBe(422);
    expect((await post(secret, { ...BODY, description: "" })).status).toBe(422);
    expect((await post(secret, "{nope")).status).toBe(400);
  });

  it("503 when the gateway has no fee address yet", async () => {
    const { secret } = await merchant();
    vi.mocked(settings.getFeeConfig).mockRejectedValueOnce(
      new settings.GatewayNotConfiguredError("no fee settings saved")
    );
    const response = await post(secret, BODY);
    expect(response.status).toBe(503);
    expect((await response.json()).error).toMatch(/not configured/);
  });

  it("same Idempotency-Key and body: 200 with the same payment, no second row", async () => {
    const { secret } = await merchant();
    const first = await post(secret, BODY, { "idempotency-key": "k1" });
    const second = await post(secret, BODY, { "idempotency-key": "k1" });
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual(await first.json());
    expect(await db.payment.count()).toBe(1);
  });

  it("same Idempotency-Key and another body: 422", async () => {
    const { secret } = await merchant();
    await post(secret, BODY, { "idempotency-key": "k1" });
    const response = await post(secret, { ...BODY, amount: 200_000 }, { "idempotency-key": "k1" });
    expect(response.status).toBe(422);
    expect(await db.payment.count()).toBe(1);
  });

  it("422 for an over-long Idempotency-Key", async () => {
    const { secret } = await merchant();
    expect((await post(secret, BODY, { "idempotency-key": "x".repeat(256) })).status).toBe(422);
  });
});

describe("GET /api/v1/payments/[id]", () => {
  it("returns the payment to its merchant", async () => {
    const { secret } = await merchant();
    const created = await (await post(secret, BODY)).json();
    const response = await get(secret, created.id);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(created);
  });

  it("404 for another merchant's payment and for an unknown id", async () => {
    const a = await merchant();
    const b = await merchant();
    const created = await (await post(a.secret, BODY)).json();
    expect((await get(b.secret, created.id)).status).toBe(404);
    expect((await get(a.secret, "pay_" + "0".repeat(32))).status).toBe(404);
  });

  it("409, no link, for a payment whose amount was changed in the database; a replay too", async () => {
    vi.spyOn(console, "error")
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {});
    const { secret } = await merchant();
    const { id } = await (await post(secret, BODY, { "idempotency-key": "k1" })).json();
    const { rawDb } = await import("@/db");
    await rawDb.payment.update({ where: { id }, data: { amount: 1_000_000 } });
    for (const response of [
      await get(secret, id),
      await post(secret, BODY, { "idempotency-key": "k1" }),
    ]) {
      expect(response.status).toBe(409);
      expect(Object.keys(await response.json())).toEqual(["error"]);
    }
  });

  it("401 without a key", async () => {
    const a = await merchant();
    const created = await (await post(a.secret, BODY)).json();
    expect((await get(null, created.id)).status).toBe(401);
  });
});

describe("POST /api/v1/payments: a price in a currency", () => {
  const price = { currency: "EUR", value: 5_000 };
  const PRICED = {
    price,
    description: "Lunch",
    successUrl: BODY.successUrl,
    cancelUrl: BODY.cancelUrl,
  };
  const OFF = "Prices in a currency are not available yet";

  beforeEach(() => {
    fiat.on = true;
  });

  it("is created without the oracle or the operator, with no sats yet", async () => {
    const { secret } = await merchant();
    const { getOperatorInfo } = await import("@/lib/ark/operator");
    vi.mocked(getOperatorInfo).mockClear().mockRejectedValue(new Error("operator down"));
    const outside = vi.fn(async () => {
      throw new Error("oracle down");
    });
    vi.stubGlobal("fetch", outside);
    try {
      const res = await post(secret, PRICED);
      expect(res.status).toBe(201);
      const payment = await res.json();
      expect(payment).toMatchObject({
        amount: null,
        fee: null,
        price,
        rate: null,
        status: "created",
      });
      expect(outside).not.toHaveBeenCalled();
      expect(getOperatorInfo).not.toHaveBeenCalled();
      const { isLinkOf, requestedTerms } = await import("@/lib/link-pin");
      const { appUrl } = await import("@/lib/config");
      const terms = requestedTerms(payment.id, payment.merchantPubkey, PRICED as never);
      expect(isLinkOf(payment.checkoutUrl, appUrl(), terms)).toBe(true);
      expect(await (await get(secret, payment.id)).json()).toEqual(payment);
    } finally {
      vi.unstubAllGlobals();
      vi.mocked(getOperatorInfo).mockImplementation(async () => ({ dust: DUST }) as never);
    }
  });

  it("is replayed by its Idempotency-Key, and another price is refused", async () => {
    const { secret } = await merchant();
    const headers = { "idempotency-key": "priced-1" };
    const first = await (await post(secret, PRICED, headers)).json();
    const again = await post(secret, PRICED, headers);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(first);
    for (const other of [
      { ...price, value: 5_001 },
      { ...price, currency: "USD" },
    ]) {
      expect((await post(secret, { ...PRICED, price: other }, headers)).status).toBe(422);
    }
    fiat.on = false;
    const off = await post(secret, PRICED, headers);
    expect(off.status).toBe(422);
    expect(await off.json()).toEqual({ error: OFF });
    expect(await db.payment.count()).toBe(1);
  });

  it("is refused with the feature off, while sats answer as before with null price and rate", async () => {
    const { secret } = await merchant();
    fiat.on = false;
    const res = await post(secret, PRICED);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: OFF });
    expect((await post(secret, { ...PRICED, price: { currency: "EUR", value: 1 } })).status).toBe(
      422
    );
    expect(await db.payment.count()).toBe(0);
    const sats = await post(secret, BODY);
    expect(sats.status).toBe(201);
    expect(await sats.json()).toMatchObject({
      amount: 100_000,
      fee: 2_500,
      price: null,
      rate: null,
    });
  });
});
