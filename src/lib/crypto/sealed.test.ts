import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sealArgs } from "@/db/sealed-columns";
import {
  PAYMENT_TERMS_FIELDS,
  PaymentAlteredError,
  assertPaymentTerms,
  paymentTermsMac,
  referenceIndex,
  referenceIndexes,
  type PaymentTerms,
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
};

describe("the seal of a payment's terms", () => {
  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));

  it("notices a change of any of them, and its removal", () => {
    const termsMac = paymentTermsMac(terms);
    expect(() => assertPaymentTerms({ ...terms, termsMac })).not.toThrow();
    for (const field of ["id", ...PAYMENT_TERMS_FIELDS] as const) {
      const value = typeof terms[field] === "number" ? 7 : "changed";
      expect(() => assertPaymentTerms({ ...terms, [field]: value, termsMac }), field).toThrow(
        PaymentAlteredError
      );
    }
    expect(() => assertPaymentTerms({ ...terms, termsMac: null })).toThrow(PaymentAlteredError);
    expect(() => assertPaymentTerms({ ...terms, termsMac: "" })).toThrow(PaymentAlteredError);
  });

  it("while migrating accepts a missing seal, never a wrong one", () => {
    vi.stubEnv("AT_REST_ALLOW_PLAINTEXT", "true");
    expect(() => assertPaymentTerms({ ...terms, termsMac: null })).not.toThrow();
    const termsMac = paymentTermsMac({ ...terms, amount: 1 });
    expect(() => assertPaymentTerms({ ...terms, termsMac })).toThrow(PaymentAlteredError);
  });

  it("needs the key: another one makes another seal", () => {
    const termsMac = paymentTermsMac(terms);
    vi.stubEnv("AT_REST_KEY", KEY_B);
    expect(() => assertPaymentTerms({ ...terms, termsMac })).toThrow(PaymentAlteredError);
    vi.stubEnv("AT_REST_KEY_PREVIOUS", KEY_A);
    expect(() => assertPaymentTerms({ ...terms, termsMac })).not.toThrow();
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

  it("clearing a column needs no row", () => {
    const args = { where: { id: 1 }, data: { body: null } };
    expect(sealArgs("SignedAction", "update", args)).toEqual(args);
  });
});
