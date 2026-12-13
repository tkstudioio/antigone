import { describe, expect, it } from "vitest";

import { formatPrice } from "@/lib/utils";

import {
  RECEIPT_FOOTER,
  buildReceiptPdf,
  receiptPdfSections,
  type ReceiptPdfData,
} from "./receipt-pdf";

const PNG_1X1 = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
  ),
  (c) => c.charCodeAt(0)
);

const data: ReceiptPdfData = {
  paymentId: "pay_" + "a".repeat(32),
  issuedAt: new Date("2026-12-13T10:00:00Z"),
  merchant: {
    name: "Coffee → Shop …",
    pubkey: "02" + "b".repeat(64),
    payoutAddress: "tark1" + "q".repeat(120),
  },
  buyer: { pubkey: "03" + "c".repeat(64), refundAddress: "tark1" + "r".repeat(120) },
  description: "Two espressos",
  reference: "order-42",
  amount: 100_000,
  fee: 2_500,
  feeBps: 250,
  contractAddress: "tark1" + "z".repeat(120),
  claimAt: new Date("2026-12-20T10:00:00Z"),
  arbitrateBy: new Date("2026-12-27T10:00:00Z"),
  network: "mutinynet",
  code: "0123-4567-89AB-CDEF-0123-4567-89AB-CDEF-AAAA",
  receiptUrl: "https://example.com/receipt/pay_x",
};

describe("receiptPdfSections", () => {
  const sections = receiptPdfSections(data);
  const rows = (title: string) => sections.find((s) => s.title === title)?.rows ?? [];

  it("has every section", () => {
    expect(sections.map((s) => s.title)).toEqual(
      expect.arrayContaining(["Merchant", "Buyer", "Description", "Price", "Terms", "Receipt code"])
    );
  });

  it("prints the price rows", () => {
    expect(rows("Price")).toEqual(
      expect.arrayContaining([
        ["Amount", formatPrice(100_000)],
        ["Gateway fee (paid by the merchant)", formatPrice(2_500)],
        ["Merchant receives", formatPrice(97_500)],
        ["Total to pay", formatPrice(100_000)],
      ])
    );
  });

  it("holds the code and the warning", () => {
    const flat = rows("Receipt code").flat();
    expect(flat).toContain(data.code);
    expect(flat).toContain("Private receipt code: keep it secret, it controls this payment");
  });

  it("is ASCII-safe", () => {
    for (const s of sections) for (const [l, v] of s.rows) expect(l + v).toMatch(/^[\x20-\x7e]*$/);
  });
});

describe("buildReceiptPdf", () => {
  it("has the footer text", () => {
    expect(RECEIPT_FOOTER).toBe("This is a payment receipt, not a tax invoice");
  });

  it("returns a PDF", async () => {
    const bytes = await buildReceiptPdf(data, PNG_1X1);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  });
});
