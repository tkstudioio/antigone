import { afterEach, describe, expect, it, vi } from "vitest";
import { isLinkOf, paymentLink, requestedTerms } from "@/lib/link-pin";
import { merchantCreatePaymentSchema } from "@/validators/payments";
import {
  createPaymentBody,
  createPaymentFormSchema,
  EMPTY_PAYMENT_FORM,
  formItemsTotal,
  formTotal,
  isRequestedLink,
} from "./payments";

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
  createPaymentFormSchema(null)
    .safeParse(value)
    .error?.issues.map((i) => i.path.join(".")) ?? [];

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
    expect(createPaymentBody(total, NO_URLS, null)).toStrictEqual({
      amount: 1200,
      description: "Haircut",
      ...NO_URLS,
    });
  });

  it("signs the return URLs, so a link that leads elsewhere is not the requested one", () => {
    const body = createPaymentBody(
      total,
      { successUrl: "https://shop.example/thanks", cancelUrl: null },
      null
    );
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
    expect(createPaymentBody(items, NO_URLS, null)).toStrictEqual({
      amount: 1000,
      items: lines,
      ...NO_URLS,
    });
    expect(createPaymentBody({ ...items, description: "Breakfast" }, NO_URLS, null)).toStrictEqual({
      ...NO_URLS,
      amount: 1000,
      items: lines,
      description: "Breakfast",
    });
  });
});

describe("a new payment in the merchant's currency", () => {
  const coffee = (unitPrice: string, quantity = "1") => ({ name: "Coffee", unitPrice, quantity });
  const fiatItems = (...lines: ReturnType<typeof coffee>[]) => ({
    ...EMPTY_PAYMENT_FORM,
    kind: "items" as const,
    items: lines,
  });
  const issues = (value: unknown, currency: "EUR" | "USD" = "EUR") =>
    createPaymentFormSchema(currency)
      .safeParse(value)
      .error?.issues.map((i) => [i.path.join("."), i.message]) ?? [];
  const typed = (amount: string) => ({ ...total, amount });

  afterEach(() => vi.unstubAllGlobals());

  it("takes a comma or a dot, with at most two decimals", () => {
    for (const amount of ["12,50", "12.50", " 12,5 ", "1", "100000"]) {
      expect(issues(typed(amount))).toEqual([]);
    }
    for (const amount of ["", "12,505", "1.000,00", "-5", "€12"]) {
      expect(issues(typed(amount))).toEqual([["amount", "Enter an amount like 12.50"]]);
    }
  });

  it("holds the price to its bounds, said in the merchant's currency", () => {
    for (const amount of ["0", "0,99", "100000,01"]) {
      expect(issues(typed(amount))).toEqual([
        ["amount", "Enter an amount from €1.00 to €100,000.00"],
      ]);
    }
    expect(issues(typed("0.99"), "USD")).toEqual([
      ["amount", "Enter an amount from $1.00 to $100,000.00"],
    ]);
  });

  it("holds the lines and their total to the bounds", () => {
    expect(issues(fiatItems(coffee("0,10", "10")))).toEqual([]);
    expect(issues(fiatItems(coffee("abc")))).toEqual([
      ["items.0.unitPrice", "Enter an amount like 12.50"],
    ]);
    expect(issues(fiatItems(coffee("0,10", "9")))).toEqual([
      ["amount", "The total must be from €1.00 to €100,000.00"],
    ]);
    expect(issues(fiatItems(coffee("100000"), coffee("0,01")))).toEqual([
      ["amount", "The total must be from €1.00 to €100,000.00"],
    ]);
  });

  it("sends the typed text as integer cents", () => {
    expect(createPaymentBody(typed("12,50"), NO_URLS, "EUR")).toStrictEqual({
      price: { currency: "EUR", value: 1250 },
      description: "Haircut",
      ...NO_URLS,
    });
    expect(createPaymentBody(typed("12.50"), NO_URLS, "USD")).toMatchObject({
      price: { currency: "USD", value: 1250 },
    });
  });

  it("adds the lines up in cents, without floating point", () => {
    const form = fiatItems(coffee("1,10", "3"));
    expect(formItemsTotal(form.items, "EUR")).toBe(330);
    expect(createPaymentBody(form, NO_URLS, "EUR")).toStrictEqual({
      price: { currency: "EUR", value: 330 },
      items: [{ name: "Coffee", unitPrice: 110, quantity: 3 }],
      ...NO_URLS,
    });
    expect(
      merchantCreatePaymentSchema.safeParse(createPaymentBody(form, NO_URLS, "EUR")).success
    ).toBe(true);
  });

  it("counts a quantity above the cap as nothing, however long, in a currency", () => {
    for (const quantity of ["1000", "9".repeat(400)]) {
      const form = fiatItems(coffee("1,10", quantity));
      expect(formItemsTotal(form.items, "EUR")).toBe(0);
      expect(formTotal(form, "EUR")).toBe(0);
    }
    // In sats the total is what it always was.
    expect(formItemsTotal([coffee("2", "1000")], null)).toBe(2000);
  });

  it("has one total for the dialog and for the body", () => {
    expect(formTotal(total, null)).toBe(1200);
    expect(formTotal(items, null)).toBe(1000);
    expect(formTotal(typed("12,50"), "EUR")).toBe(1250);
    expect(formTotal(typed("nothing"), "EUR")).toBe(0);
    expect(formTotal(fiatItems(coffee("1,10", "3")), "EUR")).toBe(330);
  });

  it("refuses the link of another price", () => {
    const origin = "https://pay.example";
    vi.stubGlobal("window", { location: { origin } });
    const body = createPaymentBody(typed("12,50"), NO_URLS, "EUR");
    const terms = requestedTerms("pay_1", "02ab", body);
    const token = "0".repeat(32);
    const answer = (price: { currency: "EUR" | "USD"; value: number }) => ({
      id: "pay_1",
      checkoutUrl: paymentLink(origin, { ...terms, price }, token),
    });
    expect(isRequestedLink(answer({ currency: "EUR", value: 1250 }), "02ab", body)).toBe(true);
    expect(isRequestedLink(answer({ currency: "EUR", value: 125 }), "02ab", body)).toBe(false);
    expect(isRequestedLink(answer({ currency: "USD", value: 1250 }), "02ab", body)).toBe(false);
  });
});
