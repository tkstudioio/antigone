import { describe, expect, it } from "vitest";
import { isLinkOf, paymentLink, requestedTerms } from "@/lib/link-pin";
import { createPaymentBody, createPaymentFormSchema, EMPTY_PAYMENT_FORM } from "./payments";

const NO_URLS = { successUrl: null, cancelUrl: null };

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
  it("sends a fixed total with its reason and the return URLs, null for none", () => {
    expect(createPaymentBody(total, NO_URLS)).toEqual({
      amount: 1200,
      description: "Haircut",
      ...NO_URLS,
    });
  });

  it("signs the return URLs, so a link that leads elsewhere is not the requested one", () => {
    const body = createPaymentBody(total, {
      successUrl: "https://shop.example/thanks",
      cancelUrl: null,
    });
    const terms = requestedTerms("pay_1", "02ab", body);
    const origin = "https://pay.example";
    const token = "0".repeat(32);
    expect(isLinkOf(paymentLink(origin, terms, token), origin, terms)).toBe(true);
    const other = { ...terms, successUrl: "https://evil.example" };
    expect(isLinkOf(paymentLink(origin, other, token), origin, terms)).toBe(false);
  });

  it("sends the items with their total, and a title only when there is one", () => {
    const lines = [
      { name: "Coffee", unitPrice: 300, quantity: 2 },
      { name: "Croissant", unitPrice: 400, quantity: 1 },
    ];
    expect(createPaymentBody(items, NO_URLS)).toEqual({ amount: 1000, items: lines, ...NO_URLS });
    expect(createPaymentBody({ ...items, description: "Breakfast" }, NO_URLS)).toEqual({
      ...NO_URLS,
      amount: 1000,
      items: lines,
      description: "Breakfast",
    });
  });
});
