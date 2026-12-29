import { inflateSync } from "node:zlib";

import { ArkAddress } from "@arkade-os/sdk";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { describe, expect, it } from "vitest";

import { currentAudience } from "@/lib/auth/audience";
import { signMessage } from "@/lib/auth/signature";
import { bodySha256Hex, canonicalSignedMessage } from "@/lib/auth/signed-envelope";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import type { CheckoutView } from "@/hooks/checkout";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { isLinkOf, viewLinkTerms } from "@/lib/link-pin";
import { MERCHANT_SETTINGS_PATH } from "@/lib/merchant/settings";
import type { RateCheck } from "@/lib/rate/check";
import { formatPrice } from "@/lib/utils";
import { testKey } from "@/test/sign-request";

import { OPERATOR } from "./contract/fixtures";
import {
  RECEIPT_FOOTER,
  buildReceiptPdf,
  receiptPdfData,
  receiptPdfSections,
  winAnsiSafe,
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
  price: null,
  rate: null,
  amount: 100_000,
  fee: 2_500,
  feeBps: 250,
  contractAddress: "tark1" + "z".repeat(120),
  claimAt: new Date("2026-12-20T10:00:00Z"),
  arbitrateBy: new Date("2026-12-27T10:00:00Z"),
  network: "mutinynet",
  code: "0123-4567-89AB-CDEF-0123-4567-89AB-CDEF-AAAA",
  receiptUrl: "https://example.com/pay/pay_x#c=1.2&r=0123456789ABCDEF0123456789ABCDEFAAAA",
  recovery: "agpay1." + "Ab0_-".repeat(320),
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
    expect(flat).toContain("Keep this receipt private: anyone who has it can collect your refund");
  });

  it("prints the recovery data only when there is some", () => {
    expect(rows("Recovery data").flat()).toContain(data.recovery);
    const without = receiptPdfSections({ ...data, recovery: null });
    expect(without.some((s) => s.title === "Recovery data")).toBe(false);
  });

  it("is WinAnsi-safe", () => {
    for (const s of sections)
      for (const [l, v] of s.rows)
        expect(l + v).toMatch(/^[\x20-\x7e\xa0-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*$/);
  });
});

describe("winAnsiSafe", () => {
  it("keeps Latin-1 and the Windows-1252 extras", () => {
    expect(winAnsiSafe("Caffè Müller")).toBe("Caffè Müller");
    expect(winAnsiSafe("“Crème brûlée” – 5 €…")).toBe("“Crème brûlée” – 5 €…");
  });

  it("replaces only what WinAnsi cannot encode", () => {
    expect(winAnsiSafe("Coffee ☕ → shop 日本")).toBe("Coffee ? -> shop ??");
    expect(winAnsiSafe("a\nb\tc")).toBe("a b c");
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

  it("prints Latin-1 names and does not throw on an emoji", async () => {
    const named = {
      ...data,
      merchant: { ...data.merchant, name: "Caffè Müller" },
      description: "Espresso ☕ 🎉",
    };
    expect(receiptPdfSections(named).flatMap((s) => s.rows.map((r) => r[1]))).toEqual(
      expect.arrayContaining(["Caffè Müller", "Espresso ? ?"])
    );
    const bytes = await buildReceiptPdf(named, PNG_1X1);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  });
});

const priced: ReceiptPdfData = {
  ...data,
  price: { currency: "EUR", value: 5_000 },
  rate: {
    bitcoin: { currency: "EUR", value: 4_514_102 },
    fixedAt: new Date("2026-12-13T09:58:00Z"),
  },
  amount: 110_766,
  fee: 1_108,
  items: [{ name: "Espresso", unitPrice: 2_500, quantity: 2 }],
};

/** The hex strings the pages draw, with the content streams inflated. */
function drawnText(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes);
  let out = "";
  let from = 0;
  for (;;) {
    const start = raw.indexOf("stream\n", from);
    if (start < 0) return out;
    const end = raw.indexOf("endstream", start);
    try {
      out += inflateSync(raw.subarray(start + 7, end)).toString("latin1");
    } catch {
      // A stream that is not deflated (the image).
    }
    from = end + 9;
  }
}

describe("receipt PDF of a priced payment", () => {
  const rows = (input: ReceiptPdfData, title: string) =>
    receiptPdfSections(input).find((s) => s.title === title)?.rows ?? [];

  it("prints the fiat total, the sats, the rate and its time", () => {
    expect(rows(priced, "Price")).toEqual([
      ["Total to pay", "€50.00"],
      ["In bitcoin", "110,766 sats"],
      ["Exchange rate", "1 BTC = €45,141.02"],
      ["Rate fixed", "2026-12-13 09:58 UTC"],
      ["Gateway fee (paid by the merchant)", "1,108 sats"],
      ["Merchant receives", "109,658 sats"],
    ]);
    expect(rows(priced, "Items")).toEqual([["€50.00", "2 x Espresso"]]);
  });

  it("stays in sats when the rate could not be verified", () => {
    const bad = { ...priced, rate: null };
    expect(rows(bad, "Price")).toEqual([
      ["Amount", "110,766 sats"],
      ["Gateway fee (paid by the merchant)", "1,108 sats"],
      ["Merchant receives", "109,658 sats"],
      ["Total to pay", "110,766 sats"],
      ["Exchange rate", "Could not be verified"],
    ]);
    expect(rows(bad, "Items")).toEqual([["about 110,766 sats", "2 x Espresso"]]);
  });

  it("draws the euro sign", async () => {
    const text = drawnText(await buildReceiptPdf(priced, PNG_1X1));
    // "€50.00" in WinAnsi.
    expect(text).toContain("<8035302E3030>");
  });
});

describe("receiptPdfData", () => {
  const merchant = testKey();
  const buyer = testKey();
  const arkAddress = () =>
    new ArkAddress(
      hex.decode(OPERATOR.signerPubkey).slice(1),
      schnorr.getPublicKey(schnorr.utils.randomSecretKey()),
      "tark"
    ).encode();
  const payoutAddress = arkAddress();
  const refundAddress = arkAddress();
  const sign = (key: ReturnType<typeof testKey>, body: unknown): SignedActionRecord => {
    const text = JSON.stringify(body);
    const bodySha256 = bodySha256Hex(new TextEncoder().encode(text));
    const envelope = {
      audience: currentAudience(),
      method: "PUT",
      path: MERCHANT_SETTINGS_PATH,
      ts: 1_700_000_000_000,
      nonce: "nonce-" + Math.random().toString(36).slice(2),
    };
    return {
      id: 1,
      pubkey: key.pubkey,
      ...envelope,
      bodySha256,
      body: text,
      signature: signMessage(canonicalSignedMessage({ ...envelope, bodySha256 }), key.privateKey),
    };
  };
  const action = sign(merchant, { displayName: "Acme Coffee", payoutAddress });
  const verified = {
    ok: true,
    params: {
      amount: 100_000,
      fee: 1_000,
      merchantPk: merchant.pubkey,
      buyerPk: buyer.pubkey,
      claimAt: 1_800_604_800,
      arbitrateBy: 1_800_864_000,
    },
    address: "tark1verifiedaddress",
    displayName: "Acme Coffee",
    feeBps: 100,
  } as unknown as VerifiedPayment;
  // The server's raw fields lie on purpose: nothing printed may come from them.
  const view = {
    id: "pay_x",
    amount: 5,
    fee: 5,
    feeBps: 9_999,
    description: "Two espressos",
    reference: "order-42",
    network: "mutinynet",
    accessToken: "ab".repeat(16),
    items: [],
    price: null,
    rate: null,
    successUrl: null,
    cancelUrl: null,
    merchant: { pubkey: "02" + "f".repeat(64), displayName: "Evil", payoutAction: action },
    contract: { address: "tark1evil", claimAt: "2000-01-01T00:00:00Z" },
  } as unknown as CheckoutView;
  const at = new Date("2026-12-13T10:00:00Z");
  const build = (v: CheckoutView) =>
    receiptPdfData(v, verified, "0123-AAAA", "https://pay.example", refundAddress, at);

  it("takes every value from the verified contract and the signed payout", () => {
    const data = build(view);
    expect(data).toMatchObject({
      paymentId: "pay_x",
      issuedAt: at,
      merchant: { name: "Acme Coffee", pubkey: merchant.pubkey, payoutAddress },
      buyer: { pubkey: buyer.pubkey, refundAddress },
      description: "Two espressos",
      reference: "order-42",
      amount: 100_000,
      fee: 1_000,
      feeBps: 100,
      contractAddress: "tark1verifiedaddress",
      network: "mutinynet",
      code: "0123-AAAA",
    });
    // The link carries the check of the order this browser verified, and the code.
    expect(data.receiptUrl).toMatch(/&r=0123AAAA$/);
    const order = { ...viewLinkTerms(view), merchantPubkey: merchant.pubkey, amount: 100_000 };
    expect(isLinkOf(data.receiptUrl, "https://pay.example", order)).toBe(true);
    expect(
      isLinkOf(data.receiptUrl, "https://pay.example", { ...order, amount: view.amount })
    ).toBe(false);
    expect(data.claimAt).toEqual(new Date(1_800_604_800_000));
    expect(data.arbitrateBy).toEqual(new Date(1_800_864_000_000));
  });

  it("takes a price and its rate from the check, never a price that failed it", () => {
    const price = { currency: "USD" as const, value: 5_000 };
    const E18 = BigInt("1000000000000000000");
    const rate = { btcUsd: BigInt(50_000) * E18, eurUsd: E18, fixedAt: 1_800_000_000 };
    const pricedView = { ...view, price, rate: null } as CheckoutView;
    const card = (check: RateCheck | null) =>
      receiptPdfData(
        pricedView,
        verified,
        "0123-AAAA",
        "https://pay.example",
        refundAddress,
        at,
        null,
        check
      );

    expect(card({ status: "ok", price, amount: 100_000, rate })).toMatchObject({
      price,
      rate: {
        bitcoin: { currency: "USD", value: 5_000_000 },
        fixedAt: new Date(1_800_000_000_000),
      },
    });
    for (const check of [{ status: "bad", reason: "signature" } as const, null]) {
      expect(card(check)).toMatchObject({ price, rate: null, amount: 100_000 });
    }
  });

  it("refuses a payout action that does not verify", () => {
    const forged = sign(buyer, { displayName: "x", payoutAddress });
    expect(() =>
      build({ ...view, merchant: { ...view.merchant, payoutAction: forged } })
    ).toThrow();
    expect(() => build({ ...view, merchant: { ...view.merchant, payoutAction: null } })).toThrow();
  });
});
