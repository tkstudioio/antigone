import { describe, expect, it } from "vitest";
import {
  createPaymentSchema,
  disputeSchema,
  merchantCreatePaymentSchema,
  refundOfferSchema,
} from "@/validators/payments";

const URLS = { successUrl: "https://shop.example/ok", cancelUrl: "https://shop.example/no" };
const ITEMS = [
  { name: "Coffee", unitPrice: 1_200, quantity: 2 },
  { name: "Croissant", unitPrice: 1_500 },
];

describe("createPaymentSchema with items", () => {
  it("accepts items whose total is the amount, with or without a description", () => {
    const parsed = createPaymentSchema.parse({ amount: 3_900, items: ITEMS, ...URLS });
    expect(parsed.description).toBeUndefined();
    expect(parsed.items?.[1]).toEqual({ name: "Croissant", unitPrice: 1_500, quantity: 1 });
    expect(
      createPaymentSchema.safeParse({
        amount: 3_900,
        description: "Breakfast",
        items: ITEMS,
        ...URLS,
      }).success
    ).toBe(true);
  });

  it("refuses an amount that is not the items' total", () => {
    const result = createPaymentSchema.safeParse({ amount: 4_000, items: ITEMS, ...URLS });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({ path: ["amount"] });
  });

  it("still requires a description without items", () => {
    expect(createPaymentSchema.safeParse({ amount: 4_000, ...URLS }).success).toBe(false);
    expect(
      createPaymentSchema.safeParse({ amount: 4_000, description: "x", ...URLS }).success
    ).toBe(true);
  });

  it("the dashboard body follows the same rules, without return URLs or metadata", () => {
    expect(merchantCreatePaymentSchema.safeParse({ amount: 3_900, items: ITEMS }).success).toBe(
      true
    );
    expect(merchantCreatePaymentSchema.safeParse({ amount: 1, items: ITEMS }).success).toBe(false);
    expect(merchantCreatePaymentSchema.safeParse({ amount: 3_900 }).success).toBe(false);
  });
});

describe("text with a lone surrogate", () => {
  const body = {
    amount: 1,
    description: "ok 🍕",
    successUrl: "https://shop.example/ok",
    cancelUrl: "https://shop.example/no",
  };
  it("is refused wherever it would be stored", () => {
    expect(createPaymentSchema.safeParse(body).success).toBe(true);
    for (const change of [
      { description: "a\uD83C" },
      { reference: "\uDF55" },
      { metadata: { note: "\uD83C" } },
      { successUrl: "https://shop.example/\uD83C" },
    ]) {
      const parsed = createPaymentSchema.safeParse({ ...body, ...change });
      expect(parsed.success, JSON.stringify(change)).toBe(false);
    }
    const txid = "ab".repeat(32);
    expect(disputeSchema.safeParse({ reason: "\uD83C", txid }).success).toBe(false);
  });
});

describe("refundOfferSchema", () => {
  const OFFER = { merchantShare: 60_000, psbt: "cHNidP8=", checkpoints: ["cHNidP8="] };

  it("takes an optional per-item breakdown", () => {
    expect(refundOfferSchema.safeParse(OFFER).success).toBe(true);
    expect(
      refundOfferSchema.safeParse({ ...OFFER, items: [{ index: 0, amount: 500 }] }).success
    ).toBe(true);
    expect(refundOfferSchema.safeParse({ ...OFFER, items: [] }).success).toBe(false);
    expect(
      refundOfferSchema.safeParse({ ...OFFER, items: [{ index: 0, amount: 0 }] }).success
    ).toBe(false);
  });
});

describe("a price in a currency", () => {
  const price = { currency: "EUR", value: 5_000 };
  const body = { price, description: "x", ...URLS };
  const issues = (
    schema: typeof createPaymentSchema | typeof merchantCreatePaymentSchema,
    b: object
  ) => (schema.safeParse(b).error?.issues ?? []).map((i) => [i.path.join("."), i.message]);
  const ONE_OF = "Send either amount (sats) or price, not both";

  for (const [name, schema] of [
    ["API", createPaymentSchema],
    ["dashboard", merchantCreatePaymentSchema],
  ] as const) {
    it(`${name}: takes amount or price, exactly one`, () => {
      expect(schema.safeParse(body).success).toBe(true);
      expect(schema.safeParse({ ...body, price: { currency: "USD", value: 100 } }).success).toBe(
        true
      );
      expect(issues(schema, { ...body, amount: 5_000 })).toEqual([["price", ONE_OF]]);
      // Neither: the answer a sats body without its amount has always had.
      expect(issues(schema, { description: "x", ...URLS })).toEqual([
        ["amount", "Invalid input: expected number, received undefined"],
      ]);
      // Said also when another field is wrong.
      expect(issues(schema, { description: "x", ...URLS, reference: 1 }).map((i) => i[0])).toEqual([
        "reference",
        "amount",
      ]);
    });

    it(`${name}: bounds the price and knows two currencies`, () => {
      for (const value of [99, 10_000_001, 150.5, "500", null]) {
        const parsed = schema.safeParse({ ...body, price: { currency: "EUR", value } });
        expect(parsed.success, String(value)).toBe(false);
      }
      expect(
        schema.safeParse({ ...body, price: { currency: "EUR", value: 10_000_000 } }).success
      ).toBe(true);
      for (const bad of [null, 5_000, { currency: "GBP", value: 500 }, { value: 500 }]) {
        expect(schema.safeParse({ ...body, price: bad }).success, JSON.stringify(bad)).toBe(false);
      }
    });

    it(`${name}: items add up to the price, to the cent`, () => {
      const items = [{ name: "Coffee", unitPrice: 120, quantity: 2 }];
      const priced = (value: number) => ({ price: { currency: "USD", value }, items, ...URLS });
      expect(schema.safeParse(priced(240)).success).toBe(true);
      for (const value of [239, 241]) {
        expect(issues(schema, priced(value))).toEqual([
          ["price", "Must equal the total of the items"],
        ]);
      }
    });
  }
});

describe("a body with neither amount nor price", () => {
  const missing = [["amount", "Invalid input: expected number, received undefined"]];
  const items = [{ name: "Coffee", unitPrice: 120, quantity: 2 }];

  for (const [name, schema] of [
    ["API", createPaymentSchema],
    ["dashboard", merchantCreatePaymentSchema],
  ] as const) {
    it(`${name}: gets the one issue a sats body without its amount always got`, () => {
      for (const body of [URLS, { ...URLS, items }, { ...URLS, description: "x" }]) {
        const issues = schema.safeParse(body).error?.issues ?? [];
        expect(
          issues.map((i) => [i.path.join("."), i.message]),
          JSON.stringify(body)
        ).toEqual(missing);
      }
    });

    it(`${name}: an array is only not an object`, () => {
      const issues = schema.safeParse([]).error?.issues ?? [];
      expect(issues.map((i) => i.path.join("."))).toEqual([""]);
    });
  }
});
