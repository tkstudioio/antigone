import { describe, expect, it } from "vitest";
import { computePaymentRef, isPaymentId, newPaymentId } from "./payment-ref";

const base = {
  merchantPk: "02" + "11".repeat(32),
  paymentId: "pay_" + "ab".repeat(16),
  reference: "order-42" as string | undefined,
  nonce: new Uint8Array(32).fill(7),
};

describe("computePaymentRef", () => {
  it("matches the fixed vector", () => {
    expect(computePaymentRef(base)).toBe(
      "ca0a634fddd6a66ec24820c3ee833f7b8955828fef5f1cd6f8aa98bb8dd35c59"
    );
  });

  it("treats an absent reference as the empty string", () => {
    const empty = "6ff9d8bd991a99816098d4b10acf70911c0de9c801c70e500972cfb7fc5021e9";
    expect(computePaymentRef({ ...base, reference: undefined })).toBe(empty);
    expect(computePaymentRef({ ...base, reference: "" })).toBe(empty);
  });

  it("changes with every input", () => {
    const ref = computePaymentRef(base);
    expect(computePaymentRef({ ...base, reference: "order-43" })).not.toBe(ref);
    expect(computePaymentRef({ ...base, paymentId: "pay_" + "cd".repeat(16) })).not.toBe(ref);
    expect(computePaymentRef({ ...base, merchantPk: "03" + "11".repeat(32) })).not.toBe(ref);
    expect(computePaymentRef({ ...base, nonce: new Uint8Array(32).fill(8) })).not.toBe(ref);
  });

  it("length-prefixes the reference so fields cannot slide into each other", () => {
    const a = computePaymentRef({ ...base, paymentId: "pay_x", reference: "yz" });
    const b = computePaymentRef({ ...base, paymentId: "pay_xy", reference: "z" });
    expect(a).not.toBe(b);
  });

  it("rejects a malformed key or nonce", () => {
    expect(() => computePaymentRef({ ...base, merchantPk: "02" + "11".repeat(31) })).toThrow();
    expect(() => computePaymentRef({ ...base, nonce: new Uint8Array(31) })).toThrow();
  });
});

describe("payment ids", () => {
  it("are pay_ plus 32 hex chars", () => {
    const id = newPaymentId();
    expect(id).toMatch(/^pay_[0-9a-f]{32}$/);
    expect(isPaymentId(id)).toBe(true);
    expect(newPaymentId()).not.toBe(id);
  });

  it("rejects other shapes", () => {
    expect(isPaymentId("pay_abc")).toBe(false);
    expect(isPaymentId("x_" + "a".repeat(32))).toBe(false);
    expect(isPaymentId("pay_" + "A".repeat(32))).toBe(false);
  });
});
