import { describe, expect, it } from "vitest";
import { createPaymentBody, createPaymentFormSchema, EMPTY_PAYMENT_FORM } from "./payments";

const total = { ...EMPTY_PAYMENT_FORM, amount: "1200", description: "Haircut" };
const items = {
  ...EMPTY_PAYMENT_FORM,
  kind: "items" as const,
  items: [
    { name: " Coffee ", unitPrice: "300", quantity: "2" },
    { name: "Croissant", unitPrice: "400", quantity: "1" },
  ],
};
const paths = (value: unknown) =>
  createPaymentFormSchema.safeParse(value).error?.issues.map((i) => i.path.join(".")) ?? [];

describe("the new payment form", () => {
  it("needs an amount and a reason for a fixed total", () => {
    expect(paths(total)).toEqual([]);
    expect(paths(EMPTY_PAYMENT_FORM).sort()).toEqual(["amount", "description"]);
    expect(paths({ ...total, amount: "1.5" })).toEqual(["amount"]);
    expect(paths({ ...total, description: "   " })).toEqual(["description"]);
  });

  it("needs a line for a list of items, not a title", () => {
    expect(paths(items)).toEqual([]);
    expect(paths({ ...items, items: [] })).toEqual(["amount"]);
  });
});

describe("createPaymentBody", () => {
  it("sends a fixed total with its reason, and leaves the merchant's defaults to the server", () => {
    expect(createPaymentBody(total)).toEqual({ amount: 1200, description: "Haircut" });
  });

  it("sends the items with their total, and a title only when there is one", () => {
    const lines = [
      { name: "Coffee", unitPrice: 300, quantity: 2 },
      { name: "Croissant", unitPrice: 400, quantity: 1 },
    ];
    expect(createPaymentBody(items)).toEqual({ amount: 1000, items: lines });
    expect(createPaymentBody({ ...items, description: "Breakfast" })).toEqual({
      amount: 1000,
      items: lines,
      description: "Breakfast",
    });
  });
});
