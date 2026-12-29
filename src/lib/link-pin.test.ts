import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import {
  checkLinkPin,
  isLinkOf,
  linkOfHash,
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
  price: null,
};
const TOKEN = "0123456789abcdef".repeat(2);
const ORIGIN = "https://pay.example";
const link = paymentLink(`${ORIGIN}/`, terms, TOKEN);
const { hash } = new URL(link);
const pinOf = (t: LinkTerms) => checkLinkPin([linkOfHash(hash)], t);

describe("the payment link", () => {
  it("carries the pin and the token in the fragment", () => {
    expect(link).toBe(`${ORIGIN}/pay/${terms.id}#c=${linkPin(terms)}.${TOKEN}`);
    expect(linkOfHash(hash)).toEqual({ pin: linkPin(terms), token: TOKEN });
    expect(isLinkOf(link, ORIGIN, terms)).toBe(true);
  });

  it("is a fixed format: the mobile app computes the same", () => {
    expect(linkPin(terms)).toMatchInlineSnapshot(`"85068c4b85cfcdf643080baa639aa6cd"`);
  });

  it("a sats order keeps the v1 text byte for byte", () => {
    // Recorded with the code from before prices in a currency existed.
    const sats: LinkTerms = {
      id: "pay_" + "01".repeat(16),
      merchantPubkey: "02" + "AB".repeat(32),
      amount: 21_000,
      price: null,
      description: "Sats order",
      items: [{ name: "Tea", unitPrice: 10_500, quantity: 2 }],
      reference: null,
      successUrl: null,
      cancelUrl: "https://shop.example/cart",
    };
    expect(linkPin(sats)).toBe("bcbc941b3bb0c0e2c29c654b694ca910");
  });

  it("a priced order is pinned by its currency and value, never by sats", () => {
    const priced: LinkTerms = { ...terms, amount: null, price: { currency: "EUR", value: 5_000 } };
    const pin = linkPin(priced);
    // A fixed format: the mobile app computes the same. The literal is the hash of the text below.
    expect(pin).toBe("2792fff8ef8bc69f9402e902567b9c46");
    const text = JSON.stringify([
      "antigone-pay:link-pin:v2",
      priced.id,
      priced.merchantPubkey,
      "EUR",
      5_000,
      priced.description,
      priced.items.map((i) => [i.name, i.unitPrice, i.quantity]),
      priced.reference,
      priced.successUrl,
      priced.cancelUrl,
    ]);
    expect(pin).toBe(bytesToHex(sha256(new TextEncoder().encode(text))).slice(0, 32));
    expect(linkPin({ ...priced, amount: 123_456 })).toBe(pin);
    expect(linkPin({ ...priced, price: { currency: "USD", value: 5_000 } })).not.toBe(pin);
    expect(linkPin({ ...priced, price: { currency: "EUR", value: 5_001 } })).not.toBe(pin);
    expect(linkPin({ ...priced, price: null })).not.toBe(pin);
  });

  it("requestedTerms of a priced order have the price and no sats", () => {
    const price = { currency: "USD", value: 1_250 } as const;
    const body = { price, description: "Lunch", successUrl: null, cancelUrl: null };
    expect(requestedTerms(terms.id, terms.merchantPubkey, body)).toMatchObject({
      amount: null,
      price,
      items: [],
    });
  });

  it("the pin changes with everything the buyer is shown", () => {
    expect(pinOf(terms)).toBe("ok");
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
      expect(pinOf({ ...terms, ...change }), JSON.stringify(change)).toBe("mismatch");
    }
  });

  it("is all or nothing: cut, damaged or without one half it is no link", () => {
    const pin = linkPin(terms);
    const bad = ["", "#", "#top", "#abc=1", "#c=", `#c=${pin}`, `#c=${pin}.`, `#c=.${TOKEN}`];
    bad.push(hash.slice(0, -1), `${hash}0`, `${hash}?utm=1`, `#c=${pin}${TOKEN}`, `#c=zz.${TOKEN}`);
    for (const text of bad) expect(linkOfHash(text), text).toBeNull();
  });

  it("does not mind the case, nor other parameters beside it", () => {
    for (const text of [hash.toUpperCase(), `${hash}&x=1`, `#x=1&${hash.slice(1)}`]) {
      expect(linkOfHash(text), text).toEqual({ pin: linkPin(terms), token: TOKEN });
    }
  });

  it("with several links, one of another order is enough to refuse", () => {
    const good = linkOfHash(hash);
    const other = { pin: "0".repeat(32), token: TOKEN };
    expect(checkLinkPin([null, null], terms)).toBe("none");
    expect(checkLinkPin([null, good], terms)).toBe("ok");
    expect(checkLinkPin([other, good], terms)).toBe("mismatch");
    expect(checkLinkPin([good, other], terms)).toBe("mismatch");
  });

  it("isLinkOf wants this gateway, the page of this payment and the whole fragment", () => {
    expect(isLinkOf(link, "https://evil.example", terms)).toBe(false);
    expect(isLinkOf(link.replace("https", "http"), ORIGIN, terms)).toBe(false);
    expect(isLinkOf(link.replace(terms.id, "pay_" + "cd".repeat(16)), ORIGIN, terms)).toBe(false);
    expect(isLinkOf(link.split("#")[0], ORIGIN, terms)).toBe(false);
    expect(isLinkOf("not a url", ORIGIN, terms)).toBe(false);
  });

  it("requestedTerms are the order as the server stores it", () => {
    const { id, merchantPubkey, amount, items, reference, successUrl, cancelUrl } = terms;
    const body = {
      amount: amount as number,
      items: [...items],
      reference: reference!,
      successUrl,
      cancelUrl,
    };
    expect(requestedTerms(id, merchantPubkey, body)).toEqual(terms);
  });
});
