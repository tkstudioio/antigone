import { describe, expect, it } from "vitest";
import {
  fullItemRefunds,
  itemLines,
  itemRefundsSchema,
  itemsTotal,
  parseItemRefunds,
  parseItems,
  paymentItemsSchema,
  refundBreakdown,
  isWellFormed,
  summarizeItems,
  validItemRefunds,
} from "@/lib/payment-items";

const ITEMS = [
  { name: "Coffee", unitPrice: 1_200, quantity: 2 },
  { name: "Croissant", unitPrice: 1_500, quantity: 1 },
  { name: "Macchiato", unitPrice: 1_400, quantity: 1 },
];

describe("payment items", () => {
  it("totals the lines and summarizes them", () => {
    expect(itemsTotal(ITEMS)).toBe(5_300);
    expect(summarizeItems(ITEMS)).toBe("2× Coffee, Croissant, Macchiato");
    expect(summarizeItems(ITEMS, 12)).toBe("2× Coffee, …");
  });

  it("never cuts an emoji in two, and refuses text that has half of one", () => {
    const pizza = [{ name: "🍕🍕🍕", unitPrice: 1, quantity: 1 }];
    for (let max = 2; max <= 6; max++) {
      const text = summarizeItems(pizza, max);
      expect(isWellFormed(text), String(max)).toBe(true);
      expect(text.length).toBeLessThanOrEqual(max);
    }
    expect(paymentItemsSchema.safeParse(pizza).success).toBe(true);
    expect(paymentItemsSchema.safeParse([{ name: "a\uD83C", unitPrice: 1 }]).success).toBe(false);
  });

  it("defaults the quantity to 1, trims names and refuses bad lines", () => {
    expect(paymentItemsSchema.parse([{ name: " Tea ", unitPrice: 900 }])).toEqual([
      { name: "Tea", unitPrice: 900, quantity: 1 },
    ]);
    for (const bad of [
      [],
      [{ name: "", unitPrice: 1 }],
      [{ name: "x", unitPrice: 0 }],
      [{ name: "x", unitPrice: 1.5 }],
      [{ name: "x", unitPrice: 1, quantity: 0 }],
      [{ name: "x", unitPrice: 1, quantity: 1000 }],
      Array.from({ length: 51 }, () => ({ name: "x", unitPrice: 1 })),
    ]) {
      expect(paymentItemsSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("reads stored columns, treating anything malformed as empty", () => {
    expect(parseItems(JSON.stringify(ITEMS))).toEqual(ITEMS);
    expect(parseItems(null)).toEqual([]);
    expect(parseItems("not json")).toEqual([]);
    expect(parseItems('[{"name":"x"}]')).toEqual([]);
    expect(parseItemRefunds('[{"index":1,"amount":5}]')).toEqual([{ index: 1, amount: 5 }]);
    expect(parseItemRefunds([{ index: 0, amount: 5 }])).toEqual([{ index: 0, amount: 5 }]);
    expect(parseItemRefunds(undefined)).toEqual([]);
    expect(parseItemRefunds("{}")).toEqual([]);
  });
});

describe("refund breakdowns", () => {
  it("accepts at most one refund per line, up to the line's total", () => {
    expect(validItemRefunds(ITEMS, [{ index: 0, amount: 2_400 }])).toBe(true);
    expect(validItemRefunds(ITEMS, [{ index: 0, amount: 2_401 }])).toBe(false);
    expect(validItemRefunds(ITEMS, [{ index: 3, amount: 1 }])).toBe(false);
    expect(validItemRefunds(ITEMS, [{ index: 1, amount: 0 }])).toBe(false);
    expect(
      validItemRefunds(ITEMS, [
        { index: 1, amount: 1 },
        { index: 1, amount: 1 },
      ])
    ).toBe(false);
    expect(
      itemRefundsSchema.safeParse([
        { index: 1, amount: 1 },
        { index: 1, amount: 1 },
      ]).success
    ).toBe(false);
  });

  it("shows a breakdown only when it adds up to what the buyer received", () => {
    const refunds = [
      { index: 2, amount: 700 },
      { index: 1, amount: 1_500 },
    ];
    expect(refundBreakdown(ITEMS, refunds, 2_200)).toEqual([
      { index: 1, amount: 1_500 },
      { index: 2, amount: 700 },
    ]);
    expect(refundBreakdown(ITEMS, refunds, 2_199)).toBeNull();
    expect(refundBreakdown(ITEMS, refunds, null)).toBeNull();
    expect(refundBreakdown(ITEMS, [], 0)).toBeNull();
    expect(refundBreakdown([], refunds, 2_200)).toBeNull();
    expect(refundBreakdown(ITEMS, [{ index: 9, amount: 2_200 }], 2_200)).toBeNull();
  });

  it("a whole refund is every line in full", () => {
    const all = fullItemRefunds(ITEMS);
    expect(refundBreakdown(ITEMS, all, itemsTotal(ITEMS))).toEqual(all);
    expect(itemLines(ITEMS, [{ index: 1, amount: 500 }])).toEqual([
      { ...ITEMS[0], index: 0, total: 2_400, refunded: 0 },
      { ...ITEMS[1], index: 1, total: 1_500, refunded: 500 },
      { ...ITEMS[2], index: 2, total: 1_400, refunded: 0 },
    ]);
  });
});
