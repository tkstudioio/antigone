import { describe, expect, it } from "vitest";
import {
  codeHex,
  formatReceiptCode,
  newReceiptCode,
  parseReceiptCode,
  receiptKeyFromCode,
} from "./receipt-code";
import { derivePubkey } from "./utils";

const sample = Uint8Array.from({ length: 16 }, (_, i) => i);

describe("receipt code", () => {
  it("formats 9 groups", () => {
    expect(formatReceiptCode(newReceiptCode())).toMatch(/^([0-9A-F]{4}-){8}[0-9A-F]{4}$/);
  });

  it("generates 16 random bytes", () => {
    const a = newReceiptCode();
    expect(a).toHaveLength(16);
    expect(codeHex(a)).not.toBe(codeHex(newReceiptCode()));
  });

  it("round trips", () => {
    const c = newReceiptCode();
    expect(parseReceiptCode(formatReceiptCode(c))).toEqual({ ok: true, code: c });
  });

  it("encodes the storage form as 32 lowercase hex", () => {
    expect(codeHex(sample)).toBe("000102030405060708090a0b0c0d0e0f");
  });

  it("accepts lowercase, spaces, newlines and no dashes", () => {
    const formatted = formatReceiptCode(sample);
    const expected = { ok: true, code: sample };
    expect(parseReceiptCode(formatted.toLowerCase())).toEqual(expected);
    expect(parseReceiptCode(formatted.replaceAll("-", ""))).toEqual(expected);
    expect(parseReceiptCode(formatted.replaceAll("-", " \n"))).toEqual(expected);
    expect(parseReceiptCode(`  ${formatted}\n`)).toEqual(expected);
  });

  it("reports a typo when one character of groups 1-8 changes", () => {
    const chars = formatReceiptCode(sample).split("");
    for (let i = 0; i < 44; i++) {
      if (chars[i] === "-") continue;
      const copy = [...chars];
      copy[i] = copy[i] === "A" ? "B" : "A";
      expect(parseReceiptCode(copy.join(""))).toEqual({ ok: false, error: "typo" });
    }
  });

  it("reports a format error", () => {
    const hex35 = formatReceiptCode(sample).replaceAll("-", "").slice(0, 35);
    expect(parseReceiptCode("")).toEqual({ ok: false, error: "format" });
    expect(parseReceiptCode(hex35)).toEqual({ ok: false, error: "format" });
    expect(parseReceiptCode(`G${hex35}`)).toEqual({ ok: false, error: "format" });
  });

  it("derives a different key per payment, deterministically", () => {
    const a = receiptKeyFromCode(sample, "pay_a");
    const b = receiptKeyFromCode(sample, "pay_b");
    expect(a.pubkey).not.toBe(b.pubkey);
    expect(receiptKeyFromCode(sample, "pay_a")).toEqual(a);
    expect(derivePubkey(a.privateKey)).toBe(a.pubkey);
  });

  it("pins the derivation vector", () => {
    // Guards the derivation against accidental change: receipts already issued must keep working.
    const { pubkey } = receiptKeyFromCode(sample, `pay_${"0".repeat(32)}`);
    expect(pubkey).toBe("033a3dae6138ef506358f111afaa189be8388bdea50c5717151dd0c43df7df4dbf");
  });
});
