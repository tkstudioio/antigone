import { describe, expect, it } from "vitest";
import {
  checkLinkPin,
  isLinkOf,
  linkPin,
  paymentLink,
  requestedTerms,
  type LinkTerms,
} from "./link-pin";

const terms: LinkTerms = {
  id: "pay_" + "ab".repeat(16),
  merchantPubkey: "02" + "11".repeat(32),
  amount: 100_000,
  description: "2× Caffè, Croissant",
  items: [
    { name: "Caffè", unitPrice: 30_000, quantity: 2 },
    { name: "Croissant", unitPrice: 40_000, quantity: 1 },
  ],
  reference: "order-42",
  successUrl: "https://shop.example/ok",
  cancelUrl: null,
};
const link = paymentLink("https://pay.example/", terms);
const hash = new URL(link).hash;

describe("the pin of a payment link", () => {
  it("is part of the link, in the fragment", () => {
    expect(link).toBe(`https://pay.example/pay/${terms.id}#c=${linkPin(terms)}`);
    expect(checkLinkPin(hash, terms)).toBe("ok");
    expect(isLinkOf(link, terms)).toBe(true);
  });

  it("is a fixed format: the mobile app computes the same", () => {
    expect(linkPin(terms)).toMatchInlineSnapshot(`"85068c4b85cfcdf643080baa639aa6cd"`);
  });

  it("changes with everything the buyer is shown", () => {
    const changes: Partial<LinkTerms>[] = [
      { id: "pay_" + "cd".repeat(16) },
      { merchantPubkey: "02" + "22".repeat(32) },
      { amount: 99_999 },
      { description: "Something else" },
      { items: [] },
      { items: [terms.items[1], terms.items[0]] },
      { reference: null },
      { reference: "" },
      { successUrl: "https://evil.example" },
      { cancelUrl: "https://evil.example" },
    ];
    for (const change of changes) {
      expect(checkLinkPin(hash, { ...terms, ...change }), JSON.stringify(change)).toBe("mismatch");
    }
  });

  it("tells a link without a pin from one with a damaged pin", () => {
    for (const none of ["", "#", "#top", "#abc=1"]) expect(checkLinkPin(none, terms)).toBe("none");
    const damaged = ["#c=", hash.slice(0, -1), hash + "0", "#c=zz", "#x=1&c=12"];
    for (const text of damaged) expect(checkLinkPin(text, terms), text).toBe("mismatch");
  });

  it("survives another case and what others append", () => {
    for (const text of [
      hash.toUpperCase(),
      `${hash}?utm_source=x`,
      `${hash}&x=1`,
      `#x=1&${hash.slice(1)}`,
    ]) {
      expect(checkLinkPin(text, terms), text).toBe("ok");
    }
  });

  it("isLinkOf wants the page of this payment and a pin", () => {
    expect(isLinkOf(link.replace(terms.id, "pay_" + "cd".repeat(16)), terms)).toBe(false);
    expect(isLinkOf(link.split("#")[0], terms)).toBe(false);
    expect(isLinkOf("not a url", terms)).toBe(false);
  });

  it("requestedTerms are the order as the server stores it", () => {
    const { id, merchantPubkey, amount, items, reference, successUrl, cancelUrl } = terms;
    const body = { amount, items: [...items], reference: reference!, successUrl, cancelUrl };
    expect(requestedTerms(id, merchantPubkey, body)).toEqual(terms);
  });
});
