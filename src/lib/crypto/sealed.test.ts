import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sealArgs } from "@/db/sealed-columns";
import {
  PAYMENT_TERMS_FIELDS,
  PaymentAlteredError,
  assertPaymentTerms,
  paymentQuoteMac,
  paymentTermsMac,
  referenceIndex,
  referenceIndexes,
  sealedAmounts,
  type PaymentTerms,
  type SealedTerms,
} from "./payment-seal";
import { AtRestError, isCurrentSeal, openValue, sealValue, type SecretContext } from "./symmetric";

const KEY_A = Buffer.alloc(32, 1).toString("base64");
const KEY_B = Buffer.alloc(32, 2).toString("base64");
const PLACE: SecretContext = ["payment", "pay_a", "description"];

beforeEach(() => {
  vi.stubEnv("AT_REST_KEY", KEY_A);
  vi.stubEnv("AT_REST_KEY_PREVIOUS", "");
  vi.stubEnv("AT_REST_ALLOW_PLAINTEXT", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("sealed values", () => {
  it("open only in the row and column they were written to", () => {
    const text = '{"b":1, "a":"è 😀"}';
    const stored = sealValue(text, PLACE);
    expect(stored).not.toContain("è");
    expect(openValue(stored, PLACE)).toBe(text);
    const elsewhere: SecretContext[] = [
      ["payment", "pay_b", "description"],
      ["payment", "pay_a", "reference"],
      ["merchant", "pay_a", "description"],
    ];
    for (const place of elsewhere) expect(() => openValue(stored, place)).toThrow(AtRestError);
  });

  it("refuse plaintext, except while a database is being migrated", () => {
    expect(() => openValue("Two coffees", PLACE)).toThrow(/plaintext/);
    vi.stubEnv("AT_REST_ALLOW_PLAINTEXT", "true");
    expect(openValue("Two coffees", PLACE)).toBe("Two coffees");
    // A damaged ciphertext is not taken for plaintext.
    expect(() => openValue(sealValue("x", PLACE).slice(0, -8), PLACE)).toThrow(AtRestError);
  });

  it("follow a key rotation", () => {
    const stored = sealValue("x", PLACE);
    vi.stubEnv("AT_REST_KEY", KEY_B);
    expect(() => openValue(stored, PLACE)).toThrow(AtRestError);
    vi.stubEnv("AT_REST_KEY_PREVIOUS", KEY_A);
    expect(openValue(stored, PLACE)).toBe("x");
    expect(isCurrentSeal(stored)).toBe(false);
    expect(isCurrentSeal(sealValue("x", PLACE))).toBe(true);
  });

  it("errors name the place and nothing else", () => {
    const error = (() => {
      try {
        openValue("my secret order", PLACE);
      } catch (e) {
        return e as Error;
      }
    })()!;
    expect(error.message).toContain("payment.description of row pay_a");
    expect(`${error.stack}${JSON.stringify(error)}`).not.toContain("secret order");
    expect(error.cause).toBeUndefined();
  });
});

const terms: PaymentTerms = {
  id: "pay_a",
  merchantPubkey: "02aa",
  amount: 1000,
  fee: 330,
  feeBps: 100,
  nonce: "00",
  description: "Two coffees",
  items: null,
  reference: "Order-42",
  successUrl: null,
  cancelUrl: null,
  feeActionId: 3,
  currency: null,
  priceValue: null,
};

const sealed = (row: PaymentTerms): SealedTerms => ({
  ...row,
  rate: null,
  quoteMac: null,
  buyerPubkey: null,
  contractAddress: null,
  termsMac: paymentTermsMac(row),
});

/** A priced payment before and after its buyer registered. */
const unregistered: PaymentTerms = {
  ...terms,
  amount: null,
  fee: null,
  currency: "EUR",
  priceValue: 5000,
};
const quote = { id: unregistered.id, amount: 110800, fee: 2770, rate: '{"fixedAt":1}' };

// Recorded at commit 6440dd8, before a payment could be priced in a currency, with KEY_A: the seals of
// the payments that exist. If one of these changes, every existing payment is refused.
const RECORDED = {
  full: "2f79af1ac287d738:fbb68b344873652ad6886a3a638180ae8a88348919496f901f226750bb484ab4",
  bare: "2f79af1ac287d738:a40f0c5a3a9094b687a44fcc923a0ba336ee847413700d68d740c3dcb3c97f19",
};
const full: PaymentTerms = {
  id: "pay_fixed_full",
  merchantPubkey: "02" + "11".repeat(32),
  amount: 100000,
  fee: 2500,
  feeBps: 250,
  nonce: "ab".repeat(32),
  description: "2× Coffee, Croissant",
  items:
    '[{"name":"Coffee","unitPrice":30000,"quantity":2},{"name":"Croissant","unitPrice":40000,"quantity":1}]',
  reference: "Order-42",
  successUrl: "https://shop.example/ok",
  cancelUrl: "https://shop.example/no",
  feeActionId: 3,
  currency: null,
  priceValue: null,
};
const bare: PaymentTerms = {
  id: "pay_fixed_bare",
  merchantPubkey: "03" + "22".repeat(32),
  amount: 1000,
  fee: 330,
  feeBps: 100,
  nonce: "00".repeat(32),
  description: "Two coffees",
  items: null,
  reference: null,
  successUrl: null,
  cancelUrl: null,
  feeActionId: null,
  currency: null,
  priceValue: null,
};

describe("the seal of a payment's terms", () => {
  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));

  it("notices a change of any of them, and its removal", () => {
    const termsMac = paymentTermsMac(terms);
    expect(() => assertPaymentTerms({ ...sealed(terms), termsMac })).not.toThrow();
    for (const field of ["id", ...PAYMENT_TERMS_FIELDS] as const) {
      const value = typeof terms[field] === "number" ? 7 : "changed";
      expect(() => assertPaymentTerms({ ...sealed(terms), [field]: value }), field).toThrow(
        PaymentAlteredError
      );
    }
    expect(() => assertPaymentTerms({ ...sealed(terms), termsMac: null })).toThrow(
      PaymentAlteredError
    );
    expect(() => assertPaymentTerms({ ...sealed(terms), termsMac: "" })).toThrow(
      PaymentAlteredError
    );
  });

  it("while migrating accepts a missing seal, never a wrong one", () => {
    vi.stubEnv("AT_REST_ALLOW_PLAINTEXT", "true");
    expect(() => assertPaymentTerms({ ...sealed(terms), termsMac: null })).not.toThrow();
    const termsMac = paymentTermsMac({ ...terms, amount: 1 });
    expect(() => assertPaymentTerms({ ...sealed(terms), termsMac })).toThrow(PaymentAlteredError);
  });

  it("needs the key: another one makes another seal", () => {
    const termsMac = paymentTermsMac(terms);
    vi.stubEnv("AT_REST_KEY", KEY_B);
    expect(() => assertPaymentTerms({ ...sealed(terms), termsMac })).toThrow(PaymentAlteredError);
    vi.stubEnv("AT_REST_KEY_PREVIOUS", KEY_A);
    expect(() => assertPaymentTerms({ ...sealed(terms), termsMac })).not.toThrow();
  });
});

describe("the seal of a sats payment", () => {
  it("is the one of before payments could be priced", () => {
    expect(paymentTermsMac(full)).toBe(RECORDED.full);
    expect(paymentTermsMac(bare)).toBe(RECORDED.bare);
    for (const [row, mac] of [
      [full, RECORDED.full],
      [bare, RECORDED.bare],
    ] as const) {
      expect(() => assertPaymentTerms({ ...sealed(row), termsMac: mac })).not.toThrow();
    }
  });
});

describe("the seals of a priced payment", () => {
  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
  const registered = () => ({
    ...sealed(unregistered),
    ...quote,
    quoteMac: paymentQuoteMac(quote),
  });
  const refused = (row: SealedTerms, what = "") =>
    expect(() => assertPaymentTerms(row), what).toThrow(PaymentAlteredError);

  it("hold before and after registration, which keeps the terms seal", () => {
    expect(() => assertPaymentTerms(sealed(unregistered))).not.toThrow();
    expect(() => assertPaymentTerms(registered())).not.toThrow();
    expect(paymentTermsMac({ ...unregistered, ...quote })).toBe(paymentTermsMac(unregistered));
  });

  it("notice a change of the price, the currency or anything registration wrote", () => {
    const row = registered();
    const changes: Partial<SealedTerms>[] = [
      { currency: "USD" },
      { currency: null },
      { priceValue: 100 },
      { priceValue: null },
      { amount: 1 },
      { fee: 1 },
      { rate: '{"fixedAt":2}' },
      { id: "pay_b" },
      { description: "Two teas" },
      { quoteMac: null },
      { quoteMac: "" },
      { termsMac: null },
    ];
    for (const change of changes) refused({ ...row, ...change }, JSON.stringify(change));
    // Turned into a sats payment.
    refused({ ...row, currency: null, priceValue: null, rate: null, quoteMac: null });
  });

  it("refuse a registered row whose sats, rate and quote seal were all cleared", () => {
    const cleared = { amount: null, fee: null, rate: null, quoteMac: null };
    for (const shown of [{ buyerPubkey: "02bb" }, { contractAddress: "tark1x" }]) {
      const row = { ...registered(), ...shown };
      expect(() => assertPaymentTerms(row)).not.toThrow();
      refused({ ...row, ...cleared }, JSON.stringify(shown));
    }
  });

  it("refuse the sats, rate and quote seal of another payment", () => {
    const other = { ...quote, id: "pay_b" };
    const { amount, fee, rate } = other;
    const theirs = { amount, fee, rate, quoteMac: paymentQuoteMac(other) };
    // Valid where it belongs, and the row it lands on has a valid terms seal.
    expect(() =>
      assertPaymentTerms({ ...sealed({ ...unregistered, id: "pay_b" }), ...theirs })
    ).not.toThrow();
    refused({ ...sealed(unregistered), ...theirs });
  });

  it("refuse a row registration only half wrote, whatever its quote seal says", () => {
    for (const some of [{ amount: 1 }, { fee: 1 }, { rate: "r" }]) {
      refused({ ...sealed(unregistered), ...some }, JSON.stringify(some));
    }
    for (const field of ["amount", "fee", "rate"] as const) {
      refused({ ...registered(), [field]: null }, field);
    }
  });

  it("is never accepted without a terms seal, even while migrating", () => {
    vi.stubEnv("AT_REST_ALLOW_PLAINTEXT", "true");
    refused({ ...sealed(unregistered), termsMac: null });
    refused({ ...registered(), termsMac: null });
    refused({ ...sealed(unregistered), currency: null, termsMac: null });
  });

  it("follows a key rotation", () => {
    const row = registered();
    vi.stubEnv("AT_REST_KEY", KEY_B);
    refused(row);
    vi.stubEnv("AT_REST_KEY_PREVIOUS", KEY_A);
    expect(() => assertPaymentTerms(row)).not.toThrow();
  });
});

describe("sealedAmounts", () => {
  it("gives the sats of a payment that has them, and refuses one that does not", () => {
    expect(sealedAmounts({ id: "pay_a", amount: 1000, fee: 330 })).toEqual({
      amount: 1000,
      fee: 330,
    });
    for (const [amount, fee] of [
      [null, null],
      [null, 330],
      [1000, null],
    ]) {
      expect(() => sealedAmounts({ id: "pay_a", amount, fee })).toThrow(PaymentAlteredError);
    }
  });
});

describe("the reference index", () => {
  it("ignores case and spaces around, and differs between merchants", () => {
    const stored = referenceIndex("02aa", "Order-42");
    expect(referenceIndexes("02aa", " order-42 ")).toEqual([stored]);
    expect(referenceIndexes("02aa", "order-4")).not.toContain(stored);
    expect(referenceIndexes("02bb", "order-42")).not.toContain(stored);
    expect(stored).not.toContain("42 ");
  });

  it("is found under the previous key too", () => {
    const stored = referenceIndex("02aa", "order-42");
    vi.stubEnv("AT_REST_KEY", KEY_B);
    vi.stubEnv("AT_REST_KEY_PREVIOUS", KEY_A);
    expect(referenceIndexes("02aa", "order-42")).toContain(stored);
  });
});

describe("sealArgs", () => {
  it("refuses a write it cannot bind to one row, and nested writes", () => {
    const write = (name: string, operation: string, args: object) => () =>
      sealArgs(name, operation, args);
    expect(
      write("Payment", "updateMany", { where: { status: "paid" }, data: { disputeReason: "x" } })
    ).toThrow(/needs `merchantPubkey`/);
    expect(write("SignedAction", "update", { where: { id: 1 }, data: { body: "x" } })).toThrow(
      /needs `pubkey`/
    );
    expect(
      write("Account", "create", { data: { pubkey: "02", merchant: { create: {} } } })
    ).toThrow(/nested writes/);
    expect(
      write("Payment", "update", { where: { id: "a" }, data: { webhookEvents: { create: {} } } })
    ).toThrow(/nested writes/);
    expect(
      write("Merchant", "update", { where: { pubkey: "02" }, data: { displayName: { set: "x" } } })
    ).toThrow(/plain string/);
  });

  it("refuses to move a row to another key or to change a payment's terms", () => {
    const where = { id: "pay_a" };
    expect(() => sealArgs("Payment", "update", { where, data: { id: "pay_b" } })).toThrow();
    for (const field of PAYMENT_TERMS_FIELDS) {
      expect(() => sealArgs("Payment", "updateMany", { where, data: { [field]: null } })).toThrow(
        /frozen/
      );
    }
  });

  it("writes what registration fixes only all together, on an unregistered priced payment", () => {
    const where = { id: "pay_a", status: "created", currency: { not: null } };
    const quoted = { amount: 1000, fee: 330, rate: "{}", quoteMac: "mac" };
    const data = { ...quoted, status: "awaiting_payment" };
    for (const operation of ["update", "updateMany"]) {
      expect(sealArgs("Payment", operation, { where, data })).toEqual({ where, data });
    }
    const refused = (args: object, what: string) =>
      expect(() => sealArgs("Payment", "updateMany", args), what).toThrow(/frozen/);
    for (const field of ["amount", "fee", "rate", "quoteMac"] as const) {
      refused({ where, data: { [field]: data[field] } }, `${field} alone`);
      refused({ where, data: { ...data, [field]: undefined } }, `without ${field}`);
      refused({ where, data: { ...data, [field]: null } }, `${field} cleared`);
    }
    refused({ where: { id: "pay_a" }, data }, "no condition");
    refused({ where: { id: "pay_a", status: "created" }, data }, "any payment");
    refused({ where: { ...where, currency: null }, data }, "a sats payment");
    refused({ where: { ...where, currency: undefined }, data }, "no currency");
    refused({ where: { ...where, status: "paid" }, data }, "registered already");
    refused({ where: { ...where, status: { in: ["created", "paid"] } }, data }, "several");
    refused({ where, data: quoted }, "the status left as it is");
    refused({ where, data: { ...quoted, status: "created" } }, "still created");
    // Nothing else that is frozen comes along.
    refused({ where, data: { ...data, priceValue: 1 } }, "the price");
    refused({ where, data: { ...data, currency: "USD" } }, "the currency");
  });

  it("clearing a column needs no row", () => {
    const args = { where: { id: 1 }, data: { body: null } };
    expect(sealArgs("SignedAction", "update", args)).toEqual(args);
  });
});
