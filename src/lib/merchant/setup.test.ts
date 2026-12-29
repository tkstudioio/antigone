import { describe, expect, it } from "vitest";
import { currencyBody, pricingCurrency, setupSteps } from "./setup";

describe("setupSteps", () => {
  it("asks the currency between the money and the end", () => {
    expect(setupSteps(true)).toEqual({
      ids: ["business", "payout", "currency", "ready"],
      labels: ["Your business", "Your money", "Your prices", "Ready"],
    });
  });

  it("without prices in a currency is the three steps as before", () => {
    expect(setupSteps(false)).toEqual({
      ids: ["business", "payout", "ready"],
      labels: ["Your business", "Your money", "Ready"],
    });
  });
});

describe("currencyBody", () => {
  it("signs the chosen currency, sats as none", () => {
    expect(currencyBody(true, "EUR")).toEqual({ defaultCurrency: "EUR" });
    expect(currencyBody(true, "USD")).toEqual({ defaultCurrency: "USD" });
    expect(currencyBody(true, "sats")).toEqual({ defaultCurrency: null });
  });

  it("leaves the key out with the flag off, so a stored currency stays", () => {
    expect(currencyBody(false, "EUR")).toStrictEqual({});
    expect(currencyBody(false, "sats")).toStrictEqual({});
  });
});

describe("pricingCurrency", () => {
  it("is the stored currency only where payments can have one", () => {
    expect(pricingCurrency(true, "EUR")).toBe("EUR");
    expect(pricingCurrency(true, null)).toBeNull();
    expect(pricingCurrency(true, undefined)).toBeNull();
    expect(pricingCurrency(false, "EUR")).toBeNull();
  });
});
