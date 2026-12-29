import { parseReceiptCode } from "@/lib/receipt-code";

// The receipt link is the payment link plus the receipt code: `<origin>/pay/<id>#c=<pin>.<token>&r=<code>`
// (docs/checkout.md#the-receipt-link). Who has it controls the buyer's side of the payment, refunds included.
// The fragment never reaches a server; the pay page takes the code out of the address as soon as it opens.

const CODE_PARAM = /(^#?|&)r=([^&]*)/i;

/** The receipt link: the payment link (which already has a fragment) and the formatted receipt code. */
export const receiptLink = (paymentUrl: string, code: string): string =>
  `${paymentUrl}&r=${code.replace(/-/g, "")}`;

/** The code in a page's fragment, as given (not checked); null when there is none. */
export const codeOfHash = (hash: string): string | null => CODE_PARAM.exec(hash)?.[2] ?? null;

/** The fragment without the receipt code: "" when nothing else is in it. */
export function hashWithoutCode(hash: string): string {
  const rest = hash
    .replace(/^#/, "")
    .split("&")
    .filter((part) => part && !/^r=/i.test(part));
  return rest.length ? `#${rest.join("&")}` : "";
}

/** What a buyer types, pastes or scans: the receipt code, or a receipt link that carries it. */
export function parseReceiptInput(input: string): ReturnType<typeof parseReceiptCode> {
  const at = input.indexOf("#");
  return parseReceiptCode(at < 0 ? input : (codeOfHash(input.slice(at).trim()) ?? ""));
}
