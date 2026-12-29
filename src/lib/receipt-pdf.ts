import { PDFDocument, PDFString, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

import type { CheckoutView } from "@/hooks/checkout";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { lineText } from "@/lib/amount-unit";
import { paymentLink, viewLinkTerms } from "@/lib/link-pin";
import { recordPrivateKey, type CheckoutKeyRecord } from "@/lib/checkout-key";
import { encodeContractBackup, type ContractBackup } from "@/lib/contract-backup";
import { verifyPayoutAction } from "@/lib/merchant/settings";
import type { RateCheck } from "@/lib/rate/check";
import { formatMoney, type Price } from "@/lib/rate/money";
import { bitcoinPrice } from "@/lib/rate/rate";
import { codeFromHex, formatReceiptCode } from "@/lib/receipt-code";
import { receiptLink } from "@/lib/receipt-link";
import { lineTotal, type PaymentItem } from "@/lib/payment-items";
import { formatPrice } from "@/lib/utils";

/** Everything the PDF prints. The caller builds it from the VERIFIED contract and signed actions. */
export type ReceiptPdfData = {
  paymentId: string;
  issuedAt: Date;
  merchant: { name: string; pubkey: string; payoutAddress: string };
  buyer: { pubkey: string; refundAddress: string };
  description: string;
  /** The items bought, as the merchant listed them (display data); absent or empty when none. */
  items?: readonly PaymentItem[];
  reference: string | null;
  /** The price of a payment priced in a currency (its items are then in cents); else null. */
  price: Price | null;
  /** The rate this browser verified for it; null when it could not be, and for sats. */
  rate: { bitcoin: Price; fixedAt: Date } | null;
  amount: number;
  fee: number;
  feeBps: number;
  contractAddress: string;
  claimAt: Date;
  arbitrateBy: Date;
  network: string;
  /** The formatted receipt code (groups joined with dashes). */
  code: string;
  /** The receipt link (`receipt-link.ts`): it opens the receipt, and who has it controls the refunds. */
  receiptUrl: string;
  /** The verified contract as one line (`encodeContractBackup`); null when it could not be built. */
  recovery: string | null;
};

export type ReceiptPdfSection = { title: string; rows: [label: string, value: string][] };

/** The row the QR sits beside; it and the QR are links to the receipt. */
const OPEN_ROW = "Open your receipt";
export const RECEIPT_CODE_WARNING =
  "Keep this receipt private: anyone who has it can collect your refund";
export const RECOVERY_NOTE =
  "Only if Antigone Pay disappears: with your receipt code, this rebuilds your payment";
export const RECEIPT_FOOTER = "This is a payment receipt, not a tax invoice";

/** The Windows-1252 (WinAnsi) characters at 0x80..0x9F, where Latin-1 has C1 controls. */
const WIN_ANSI_EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";

/**
 * Standard Helvetica is WinAnsi-encoded: keep what it can encode (printable ASCII, Latin-1 such as
 * "Caffè Müller", and the Windows-1252 extras), replace the rest with "?" (pdf-lib would throw).
 */
export function winAnsiSafe(text: string): string {
  return Array.from(
    text
      .replace(/→/g, "->")
      .replace(/[\r\n\t]+/g, " ")
      .normalize("NFC")
  )
    .map((ch) => {
      const code = ch.codePointAt(0)!;
      const ok =
        (code >= 0x20 && code <= 0x7e) ||
        (code >= 0xa0 && code <= 0xff) ||
        WIN_ANSI_EXTRA.includes(ch);
      return ok ? ch : "?";
    })
    .join("");
}

function utc(date: Date): string {
  return date.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

/** In the currency only for a rate that verified; without one, sats (lines are then approximate). */
function priceRows(data: ReceiptPdfData): [string, string][] {
  const fee: [string, string][] = [
    ["Gateway fee (paid by the merchant)", formatPrice(data.fee)],
    ["Merchant receives", formatPrice(data.amount - data.fee)],
  ];
  if (data.price && data.rate) {
    return [
      ["Total to pay", formatMoney(data.price)],
      ["In bitcoin", formatPrice(data.amount)],
      ["Exchange rate", `1 BTC = ${formatMoney(data.rate.bitcoin)}`],
      ["Rate fixed", utc(data.rate.fixedAt)],
      ...fee,
    ];
  }
  return [
    ["Amount", formatPrice(data.amount)],
    ...fee,
    ["Total to pay", formatPrice(data.amount)],
    ...(data.price ? ([["Exchange rate", "Could not be verified"]] as [string, string][]) : []),
  ];
}

/** The exact text the PDF prints, section by section. Pure. */
export function receiptPdfSections(data: ReceiptPdfData): ReceiptPdfSection[] {
  const s = winAnsiSafe;
  return [
    {
      title: "Receipt",
      rows: [
        ["Payment ID", s(data.paymentId)],
        ["Issued", utc(data.issuedAt)],
        ["Reference", s(data.reference ?? "-")],
        ["Network", s(data.network)],
      ],
    },
    {
      title: "Merchant",
      rows: [
        ["Name", s(data.merchant.name)],
        ["Public key", s(data.merchant.pubkey)],
        ["Payout address", s(data.merchant.payoutAddress)],
      ],
    },
    {
      title: "Buyer",
      rows: [
        ["Public key", s(data.buyer.pubkey)],
        ["Refund address", s(data.buyer.refundAddress)],
      ],
    },
    { title: "Description", rows: [["Item", s(data.description)]] },
    // One row per line: the line's total, then "quantity x name".
    ...(data.items?.length
      ? [
          {
            title: "Items",
            rows: data.items.map((item): [string, string] => [
              lineText({
                price: data.price,
                amount: data.amount,
                unit: data.rate ? "currency" : "sats",
                value: lineTotal(item),
              }),
              s(`${item.quantity} x ${item.name}`),
            ]),
          },
        ]
      : []),
    {
      title: "Price",
      rows: priceRows(data),
    },
    {
      title: "Terms",
      rows: [
        ["Contract address", s(data.contractAddress)],
        ["Dispute window ends", utc(data.claimAt)],
        ["Arbitration deadline", utc(data.arbitrateBy)],
        ["Gateway fee rate", `${(data.feeBps / 100).toFixed(2)}%`],
      ],
    },
    {
      title: "Receipt code",
      rows: [
        [OPEN_ROW, "Tap here, or scan the QR code"],
        ["Warning", RECEIPT_CODE_WARNING],
        // By hand: the page without its fragment, which then asks for the code.
        ["Payment page", s(data.receiptUrl.split("#")[0])],
        ["Code", s(data.code)],
      ],
    },
    // With the code above, enough to rebuild the contract and act on it without the gateway.
    ...(data.recovery
      ? [
          {
            title: "Recovery data",
            rows: [
              ["What it is for", RECOVERY_NOTE] as [string, string],
              ["Recovery data", s(data.recovery)] as [string, string],
            ],
          },
        ]
      : []),
  ];
}

/** Split text into lines no wider than `width`; long unbroken values are cut by character. */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= width) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    let rest = word;
    while (font.widthOfTextAtSize(rest, size) > width) {
      let n = rest.length;
      while (n > 1 && font.widthOfTextAtSize(rest.slice(0, n), size) > width) n--;
      lines.push(rest.slice(0, n));
      rest = rest.slice(n);
    }
    line = rest;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

const MARGIN = 48;
const PAGE: [number, number] = [595.28, 841.89]; // A4
const LABEL_W = 140;
const QR_SIZE = 110;

/** Build the A4 receipt PDF entirely in memory. `qrPng` encodes `receiptUrl`. */
export async function buildReceiptPdf(
  data: ReceiptPdfData,
  qrPng: Uint8Array
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Antigone receipt ${data.paymentId}`);
  pdf.setCreator("Antigone");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const mono = await pdf.embedFont(StandardFonts.Courier);
  const qr = await pdf.embedPng(qrPng);
  const ink = rgb(0.1, 0.1, 0.1);
  const muted = rgb(0.4, 0.4, 0.4);
  const contentW = PAGE[0] - 2 * MARGIN;

  let page: PDFPage = pdf.addPage(PAGE);
  let y = PAGE[1] - MARGIN;

  const ensure = (needed: number) => {
    if (y - needed < MARGIN + 30) {
      page = pdf.addPage(PAGE);
      y = PAGE[1] - MARGIN;
    }
  };

  page.drawText("Antigone", { x: MARGIN, y: y - 22, size: 26, font: bold, color: ink });
  page.drawText("Payment receipt", {
    x: PAGE[0] - MARGIN - 100,
    y: y - 20,
    size: 14,
    font,
    color: muted,
  });
  y -= 36;
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: PAGE[0] - MARGIN, y },
    thickness: 1.5,
    color: ink,
  });
  y -= 18;

  /** Makes a rectangle of the page open the receipt link. */
  const linkArea = (x: number, bottom: number, width: number, height: number) =>
    page.node.addAnnot(
      pdf.context.register(
        pdf.context.obj({
          Type: "Annot",
          Subtype: "Link",
          Rect: [x, bottom, x + width, bottom + height],
          Border: [0, 0, 0],
          A: { Type: "Action", S: "URI", URI: PDFString.of(data.receiptUrl) },
        })
      )
    );

  for (const section of receiptPdfSections(data)) {
    const isCode = section.title === "Receipt code";
    ensure(isCode ? QR_SIZE + 60 : 40);
    page.drawText(section.title.toUpperCase(), {
      x: MARGIN,
      y: y - 8,
      size: 9,
      font: bold,
      color: muted,
    });
    y -= 15;
    const valueX = MARGIN + LABEL_W;
    const fullW = contentW - LABEL_W;
    for (const [label, value] of section.rows) {
      const isOpen = isCode && label === OPEN_ROW;
      const strong = label === "Total to pay" || isOpen;
      const recovery = label === "Recovery data";
      const valueFont = strong ? bold : label === "Code" || recovery ? mono : font;
      const size = recovery
        ? 7
        : label === "Code" || label === "Payment page" || /key|address/i.test(label)
          ? 9
          : 10;
      const valueW = isOpen ? fullW - QR_SIZE - 12 : fullW;
      const lines = wrap(value, valueFont, size, valueW);
      const labelLines = wrap(label, font, 10, LABEL_W - 10);
      const rowLines = Math.max(lines.length, labelLines.length);
      ensure(rowLines * 12 + 4);
      labelLines.forEach((l, i) =>
        page.drawText(l, { x: MARGIN, y: y - 10 - i * 12, size: 10, font, color: muted })
      );
      lines.forEach((l, i) =>
        page.drawText(l, { x: valueX, y: y - 10 - i * 12, size, font: valueFont, color: ink })
      );
      if (isOpen) {
        linkArea(valueX, y - rowLines * 12 - 2, valueW, rowLines * 12 + 2);
        linkArea(PAGE[0] - MARGIN - QR_SIZE, y - QR_SIZE, QR_SIZE, QR_SIZE);
        page.drawImage(qr, {
          x: PAGE[0] - MARGIN - QR_SIZE,
          y: y - QR_SIZE,
          width: QR_SIZE,
          height: QR_SIZE,
        });
        y -= Math.max(rowLines * 12, QR_SIZE);
      } else {
        y -= rowLines * 12;
      }
      y -= 3;
    }
    y -= 8;
  }

  for (const p of pdf.getPages()) {
    p.drawText(RECEIPT_FOOTER, { x: MARGIN, y: MARGIN - 6, size: 8, font, color: muted });
  }
  return pdf.save();
}

/**
 * The PDF's content from the VERIFIED contract and the merchant's signed payout, never from the
 * server's raw fields. Throws when the payout action does not verify (fail closed).
 */
export function receiptPdfData(
  view: CheckoutView,
  verified: VerifiedPayment,
  code: string,
  origin: string,
  refundAddress: string,
  issuedAt: Date = new Date(),
  recovery: string | null = null,
  rateCheck: RateCheck | null = null
): ReceiptPdfData {
  const { params } = verified;
  const payout = verifyPayoutAction(view.merchant.payoutAction, params.merchantPk);
  if (!payout.ok) throw new Error("The merchant payout record does not verify");
  return {
    paymentId: view.id,
    issuedAt,
    merchant: {
      name: verified.displayName,
      pubkey: params.merchantPk,
      payoutAddress: payout.body.payoutAddress,
    },
    buyer: { pubkey: params.buyerPk, refundAddress },
    description: view.description,
    items: view.items,
    reference: view.reference,
    price: view.price,
    // A check that passed converted this very price into the contract's sats.
    rate:
      view.price && rateCheck?.status === "ok"
        ? {
            bitcoin: bitcoinPrice(view.price.currency, rateCheck.rate),
            fixedAt: new Date(rateCheck.rate.fixedAt * 1000),
          }
        : null,
    amount: params.amount,
    fee: params.fee,
    feeBps: verified.feeBps,
    contractAddress: verified.address,
    claimAt: new Date(params.claimAt * 1000),
    arbitrateBy: new Date(params.arbitrateBy * 1000),
    network: view.network,
    code,
    receiptUrl: receiptLink(
      paymentLink(
        origin,
        { ...viewLinkTerms(view), merchantPubkey: params.merchantPk, amount: params.amount },
        view.accessToken
      ),
      code
    ),
    recovery,
  };
}

/**
 * What the code card next to the QR shows for a code record of a VERIFIED contract: the
 * formatted code and the PDF's data. Null (fail closed: no QR either)
 * when the stored code cannot yield the record's key or the payout record does not verify. Pure
 * apart from `issuedAt`; callers memoise it on its inputs (it re-verifies a Schnorr signature).
 */
export function receiptCodeCardData(
  view: CheckoutView,
  verified: VerifiedPayment,
  record: CheckoutKeyRecord,
  origin: string,
  backup: ContractBackup | null,
  rateCheck: RateCheck | null = null
): { code: string; pdfData: ReceiptPdfData } | null {
  try {
    const bytes = record.code ? codeFromHex(record.code) : null;
    if (!bytes || !recordPrivateKey(record, view.id)) return null;
    const code = formatReceiptCode(bytes);
    const recovery = backup ? encodeContractBackup(backup) : null;
    return {
      code,
      pdfData: receiptPdfData(
        view,
        verified,
        code,
        origin,
        record.refundAddress,
        new Date(),
        recovery,
        rateCheck
      ),
    };
  } catch {
    return null;
  }
}
