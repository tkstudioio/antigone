import { describe, expect, it } from "vitest";
import { linkOfHash } from "./link-pin";
import { codeFromHex, codeHex, formatReceiptCode } from "./receipt-code";
import { codeOfHash, hashWithoutCode, parseReceiptInput, receiptLink } from "./receipt-link";

const code = codeFromHex("0123456789abcdef".repeat(2))!;
const fragment = `#c=${"a".repeat(32)}.${"b".repeat(32)}`;
const link = receiptLink(`https://pay.example/pay/pay_x${fragment}`, formatReceiptCode(code));
const { hash } = new URL(link);

describe("the receipt link", () => {
  it("carries the code next to the payment link, only in the fragment", () => {
    expect(linkOfHash(hash)).toEqual({ pin: "a".repeat(32), token: "b".repeat(32) });
    expect(codeOfHash(hash)).toBe(formatReceiptCode(code).replace(/-/g, ""));
    expect(link.split("#")[0]).toBe("https://pay.example/pay/pay_x");
  });

  it("leaves the payment link when the code is taken out", () => {
    expect(hashWithoutCode(hash)).toBe(fragment);
    expect(hashWithoutCode("#r=abc")).toBe("");
    expect(codeOfHash(fragment)).toBeNull();
    expect(codeOfHash("")).toBeNull();
  });

  it("is accepted where the code is", () => {
    for (const input of [link, link.toUpperCase(), ` ${link}\n`, formatReceiptCode(code)]) {
      const parsed = parseReceiptInput(input);
      expect(parsed.ok && codeHex(parsed.code)).toBe(codeHex(code));
    }
  });

  it("refuses a link without a code, or with a damaged one", () => {
    expect(parseReceiptInput(link.replace(/&r=.*/, ""))).toEqual({ ok: false, error: "format" });
    expect(parseReceiptInput(link.slice(0, -1))).toEqual({ ok: false, error: "format" });
    const typo = link.slice(0, -1) + (link.endsWith("0") ? "1" : "0");
    expect(parseReceiptInput(typo)).toEqual({ ok: false, error: "typo" });
  });
});
