import { describe, expect, it, vi } from "vitest";

import { amountText, createAmountUnitStore, lineText } from "./amount-unit";
import type { Price } from "./rate/money";

const price: Price = { currency: "EUR", value: 5_000 };
const amount = 110_805;

describe("amountText", () => {
  it("is sats alone without a price", () => {
    expect(amountText({ price: null, amount, unit: "currency" })).toBe("110,805 sats");
    expect(amountText({ price: null, amount, unit: "sats" })).toBe("110,805 sats");
    expect(amountText({ price: null, amount: null, unit: "currency" })).toBe("—");
  });
  it("follows the unit of a priced payment", () => {
    expect(amountText({ price, amount, unit: "currency" })).toBe("€50.00");
    expect(amountText({ price, amount, unit: "sats" })).toBe("110,805 sats");
  });
  it("shows the price while there are no sats yet", () => {
    expect(amountText({ price, amount: null, unit: "sats" })).toBe("€50.00");
  });
  it("never throws on a value that is no money", () => {
    const bad: Price = { currency: "EUR", value: 1.5 };
    expect(amountText({ price: bad, amount, unit: "currency" })).toBe("—");
  });
});

describe("lineText", () => {
  it("reads a line of a sats payment as sats", () => {
    expect(lineText({ price: null, amount, unit: "currency", value: 1_200 })).toBe("1,200 sats");
  });
  it("reads a line of a priced payment as cents, never as sats", () => {
    expect(lineText({ price, amount, unit: "currency", value: 1_200 })).toBe("€12.00");
  });
  it("marks a line in sats as approximate: its share of the total", () => {
    // 1200 / 5000 of 110,805 sats.
    expect(lineText({ price, amount, unit: "sats", value: 1_200 })).toBe("about 26,593 sats");
  });
  it("keeps the currency while there are no sats yet", () => {
    expect(lineText({ price, amount: null, unit: "sats", value: 1_200 })).toBe("€12.00");
  });
  it("never throws", () => {
    const zero: Price = { currency: "EUR", value: 0 };
    expect(lineText({ price: zero, amount, unit: "sats", value: 1 })).toBe("—");
  });
});

describe("amount unit store", () => {
  const memory = () => {
    const data = new Map<string, string>();
    return {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    };
  };

  it("starts on the currency and remembers the choice", () => {
    const storage = memory();
    const store = createAmountUnitStore(() => storage);
    expect(store.get()).toBe("currency");
    store.set("sats");
    expect(store.get()).toBe("sats");
    expect(createAmountUnitStore(() => storage).get()).toBe("sats");
  });
  it("ignores a stored value that is no unit", () => {
    const storage = memory();
    storage.setItem("antigone-pay-amount-unit", "gold");
    expect(createAmountUnitStore(() => storage).get()).toBe("currency");
  });
  it("still switches when the browser refuses storage", () => {
    const broken = () => {
      throw new Error("denied");
    };
    for (const storage of [broken, () => null, () => ({ getItem: broken, setItem: broken })]) {
      const store = createAmountUnitStore(storage);
      const listener = vi.fn();
      store.subscribe(listener);
      expect(store.get()).toBe("currency");
      store.set("sats");
      expect(store.get()).toBe("sats");
      expect(listener).toHaveBeenCalledTimes(1);
    }
  });
});
