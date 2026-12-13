import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

import { formatPrice } from "@/lib/utils";

/** Everything the PDF prints. The caller builds it from the VERIFIED contract and signed actions. */
export type ReceiptPdfData = {
  paymentId: string;
  issuedAt: Date;
  merchant: { name: string; pubkey: string; payoutAddress: string };
  buyer: { pubkey: string; refundAddress: string };
  description: string;
  reference: string | null;
  amount: number;
  fee: number;
  feeBps: number;
  contractAddress: string;
  claimAt: Date;
  arbitrateBy: Date;
  network: string;
  /** The formatted receipt code (groups joined with dashes). */
  code: string;
  /** `<origin>/receipt/<id>`, without the secret. */
  receiptUrl: string;
};

export type ReceiptPdfSection = { title: string; rows: [label: string, value: string][] };

export const RECEIPT_CODE_WARNING =
  "Private receipt code: keep it secret, it controls this payment";
export const RECEIPT_FOOTER = "This is a payment receipt, not a tax invoice";

/** Standard Helvetica is WinAnsi: replace anything outside printable ASCII. */
export function asciiSafe(text: string): string {
  return text
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...")
    .replace(/→/g, "->")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^\x20-\x7e]/g, "?");
}

function utc(date: Date): string {
  return date.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

/** The exact text the PDF prints, section by section. Pure. */
export function receiptPdfSections(data: ReceiptPdfData): ReceiptPdfSection[] {
  const s = asciiSafe;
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
    {
      title: "Price",
      rows: [
        ["Amount", formatPrice(data.amount)],
        ["Gateway fee (paid by the merchant)", formatPrice(data.fee)],
        ["Merchant receives", formatPrice(data.amount - data.fee)],
        ["Total to pay", formatPrice(data.amount)],
      ],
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
        ["Code", s(data.code)],
        ["Receipt page", s(data.receiptUrl)],
        ["Warning", RECEIPT_CODE_WARNING],
      ],
    },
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

/** Build the A4 receipt PDF entirely in memory. `qrPng` encodes the code without dashes. */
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

  for (const section of receiptPdfSections(data)) {
    const isCode = section.title === "Receipt code";
    ensure(isCode ? QR_SIZE + 40 : 50);
    page.drawText(section.title.toUpperCase(), {
      x: MARGIN,
      y: y - 10,
      size: 9,
      font: bold,
      color: muted,
    });
    y -= 18;
    const valueX = MARGIN + LABEL_W;
    const valueW = contentW - LABEL_W - (isCode ? QR_SIZE + 12 : 0);
    const sectionTop = y;
    for (const [label, value] of section.rows) {
      const strong = label === "Total to pay" || label === "Warning";
      const valueFont = strong ? bold : label === "Code" ? mono : font;
      const size = label === "Code" ? 9 : 10;
      const lines = wrap(value, valueFont, size, valueW);
      ensure(lines.length * 13 + 6);
      page.drawText(label, { x: MARGIN, y: y - 10, size: 10, font, color: muted });
      for (const line of lines) {
        page.drawText(line, { x: valueX, y: y - 10, size, font: valueFont, color: ink });
        y -= 13;
      }
      y -= 4;
    }
    if (isCode) {
      // The QR sits to the right of the rows, on the same page as the section start.
      const qrY = sectionTop - QR_SIZE;
      page.drawImage(qr, {
        x: PAGE[0] - MARGIN - QR_SIZE,
        y: qrY,
        width: QR_SIZE,
        height: QR_SIZE,
      });
      y = Math.min(y, qrY - 4);
    }
    y -= 10;
  }

  for (const p of pdf.getPages()) {
    p.drawText(RECEIPT_FOOTER, { x: MARGIN, y: MARGIN - 6, size: 8, font, color: muted });
  }
  return pdf.save();
}
