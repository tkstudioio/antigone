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
