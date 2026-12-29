import { describe, expect, it } from "vitest";
import { businessSaved, currencyBody, pricingCurrency, setupSave, setupSteps } from "./setup";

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

const TARK =
  "tark1qpttx29npj9ltqu7yszcw3u8jsytmvmzg8wfctnuvx065y4jjgyk0pzfa7x0n6tf73h7t69ff2almqm5m5ems866hd6zfsxcsx3z4cmx9pjjzj";
const OTHER =
  "tark1qpttx29npj9ltqu7yszcw3u8jsytmvmzg8wfctnuvx065y4jjgykwr8htd8j5ck3yc8pplvfdqc7g2nu597ed7ylt5px5cxzny9ytzpu82ywrn";
const VALUES = { displayName: "Acme Coffee", payoutAddress: TARK };
const STORED = {
  ...VALUES,
  defaultLinkTtlMinutes: 60,
  defaultSuccessUrl: "https://shop.example/thanks",
  defaultCancelUrl: null,
};
const DEFAULTS = {
  defaultLinkTtlMinutes: null,
  defaultSuccessUrl: null,
  defaultCancelUrl: null,
};

describe("businessSaved", () => {
  it("is true only for the stored name and address", () => {
    expect(businessSaved(STORED, VALUES)).toBe(true);
    expect(businessSaved(null, VALUES)).toBe(false);
    expect(businessSaved(STORED, { ...VALUES, displayName: "Acme Tea" })).toBe(false);
    expect(businessSaved(STORED, { ...VALUES, payoutAddress: OTHER })).toBe(false);
  });

  it("compares a typed name as it is signed: trimmed", () => {
    expect(businessSaved(STORED, { ...VALUES, displayName: " Acme Coffee " })).toBe(true);
  });
});

describe("setupSave", () => {
  it("on the first save signs the business, then the currency with no other default", () => {
    expect(setupSave(true, null, VALUES, "EUR")).toEqual({
      settings: VALUES,
      checkout: { ...DEFAULTS, defaultCurrency: "EUR" },
    });
  });

  it("on a retry after the second request failed signs only the currency", () => {
    expect(setupSave(true, STORED, VALUES, "sats")).toEqual({
      settings: null,
      checkout: {
        defaultLinkTtlMinutes: 60,
        defaultSuccessUrl: "https://shop.example/thanks",
        defaultCancelUrl: null,
        defaultCurrency: null,
      },
    });
  });

  it("signs the business again when an answer was changed after Back", () => {
    const changed = { ...VALUES, displayName: "Acme Tea" };
    expect(setupSave(true, STORED, changed, "USD").settings).toEqual(changed);
  });

  it("with the flag off saves the business alone", () => {
    expect(setupSave(false, null, VALUES, null)).toStrictEqual({
      settings: VALUES,
      checkout: null,
    });
  });
});
