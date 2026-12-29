// NOTE: no `server-only` import, like `symmetric.ts`: `scripts/reencrypt-secrets.ts` runs it through tsx.
//
// What of a payment is frozen at creation, and what registration fixes of one priced in a currency,
// sealed with a key the database does not have, so a row rewritten by somebody who can only write to the
// database is refused (docs/data.md#sealed-payments).
import { timingSafeEqual } from "node:crypto";
import {
  AtRestError,
  UNREADABLE,
  keyedDigest,
  keyedDigests,
  matchesDigest,
  plaintextAllowed,
} from "./symmetric";

/** Everything frozen at creation, as stored (after decryption). */
export type PaymentTerms = {
  id: string;
  merchantPubkey: string;
  /** Sats. A priced payment has none until its buyer registers, and its quote seal covers them. */
  amount: number | null;
  fee: number | null;
  feeBps: number;
  nonce: string;
  description: string;
  items: string | null;
  reference: string | null;
  successUrl: string | null;
  cancelUrl: string | null;
  /** The signed fee settings the payment was created with. */
  feeActionId: number | null;
  /** The price of a payment asked in a currency (integer cents); both null for one asked in sats. */
  currency: string | null;
  priceValue: number | null;
};

/** The terms of a payment in sats, in the order its seal writes them: changing it breaks every seal. */
const SATS_FIELDS = [
  "merchantPubkey",
  "amount",
  "fee",
  "feeBps",
  "nonce",
  "description",
  "items",
  "reference",
  "successUrl",
  "cancelUrl",
  "feeActionId",
] as const satisfies readonly (keyof PaymentTerms)[];

/** What the seal of a priced payment adds. */
const PRICE_FIELDS = ["currency", "priceValue"] as const satisfies readonly (keyof PaymentTerms)[];

/**
 * The columns behind {@link PaymentTerms} other than the id: never updated, except `amount` and `fee` of a
 * priced payment by its registration (`sealed-columns.ts`).
 */
export const PAYMENT_TERMS_FIELDS = [...SATS_FIELDS, ...PRICE_FIELDS] as const;

/** What registration writes on a priced payment, all together, under {@link paymentQuoteMac}. */
export const PAYMENT_QUOTE_FIELDS = ["amount", "fee", "rate", "quoteMac"] as const;

/** Prisma `select` for {@link assertPaymentTerms}. */
export const PAYMENT_TERMS_SELECT = {
  id: true,
  merchantPubkey: true,
  amount: true,
  fee: true,
  feeBps: true,
  nonce: true,
  description: true,
  items: true,
  reference: true,
  successUrl: true,
  cancelUrl: true,
  feeActionId: true,
  currency: true,
  priceValue: true,
  termsMac: true,
  rate: true,
  quoteMac: true,
  buyerPubkey: true,
  contractAddress: true,
} as const;

const isPriced = (terms: Pick<PaymentTerms, "currency" | "priceValue">) =>
  terms.currency != null || terms.priceValue != null;

function termsText(terms: PaymentTerms): string {
  const priced = isPriced(terms);
  const values = SATS_FIELDS.map((field) =>
    // Not frozen at creation on a priced payment: registration leaves this seal as it is.
    priced && (field === "amount" || field === "fee") ? null : (terms[field] ?? null)
  );
  if (priced) values.push(...PRICE_FIELDS.map((field) => terms[field] ?? null));
  return JSON.stringify([terms.id, ...values]);
}

export const paymentTermsMac = (terms: PaymentTerms) =>
  keyedDigest("payment-terms", termsText(terms));

export const matchesTermsMac = (terms: PaymentTerms, mac: string) =>
  matchesDigest(mac, "payment-terms", termsText(terms));

/** What registration fixes on a priced payment. */
export type PaymentQuote = { id: string; amount: number; fee: number; rate: string };

const quoteText = ({ id, amount, fee, rate }: PaymentQuote) =>
  JSON.stringify([id, amount, fee, rate]);

export const paymentQuoteMac = (quote: PaymentQuote) =>
  keyedDigest("payment-quote", quoteText(quote));

/** The stored terms of a payment are not the ones it was created with (409). */
export class PaymentAlteredError extends Error {
  constructor(readonly paymentId: string) {
    super("This payment's record was changed after it was created: it cannot be used");
    this.name = "PaymentAlteredError";
  }
}

export type SealedTerms = PaymentTerms & {
  termsMac: string | null;
  rate: string | null;
  quoteMac: string | null;
  /** Not sealed here: either says the row was registered. */
  buyerPubkey: string | null;
  contractAddress: string | null;
};

/** Whether what registration wrote on a priced row is what it sealed, or it was not registered. */
function hasSealedQuote(row: SealedTerms): boolean {
  const { id, amount, fee, rate, quoteMac } = row;
  // A registered row emptied of all of it is no unregistered one.
  const registered = row.buyerPubkey !== null || row.contractAddress !== null;
  if (!registered && amount === null && fee === null && rate === null) return true;
  if (amount === null || fee === null || rate === null || quoteMac === null) return false;
  return matchesDigest(quoteMac, "payment-quote", quoteText({ id, amount, fee, rate }));
}

/**
 * Whether the row is the one its creation sealed, and, of a priced one, its registration. A row without a
 * seal is not (removing it must not help), except a sats one while `AT_REST_ALLOW_PLAINTEXT` is on: priced
 * rows can only be newer than the seals. Nor is one with a term that does not open.
 */
export function hasSealedTerms(row: SealedTerms): boolean {
  try {
    if (row.termsMac !== null) {
      return matchesTermsMac(row, row.termsMac) && (!isPriced(row) || hasSealedQuote(row));
    }
    if (isPriced(row)) return false;
    // Reads every term: one that is encrypted in a row without a seal does not open (sealed-columns.ts).
    return plaintextAllowed() && !PAYMENT_TERMS_FIELDS.some((f) => row[f] === UNREADABLE);
  } catch (error) {
    if (error instanceof AtRestError) return false;
    throw error;
  }
}

/** Throws {@link PaymentAlteredError} unless {@link hasSealedTerms}. */
export function assertPaymentTerms(row: SealedTerms): void {
  if (hasSealedTerms(row)) return;
  console.error("[payments] the stored terms do not match their seal", row.id);
  throw new PaymentAlteredError(row.id);
}

/**
 * The sats of a payment that has a contract. A priced one has none before its buyer registers: asking for
 * them then, or finding them gone later, is an altered record.
 */
export function sealedAmounts(row: { id: string; amount: number | null; fee: number | null }) {
  const { id, amount, fee } = row;
  if (amount === null || fee === null) throw new PaymentAlteredError(id);
  return { amount, fee };
}

/** Seals who the buyer is: that key may read the order (`POST /api/pay/<id>/read`). */
export const buyerMac = (paymentId: string, buyerPubkey: string) =>
  keyedDigest("payment-buyer", JSON.stringify([paymentId, buyerPubkey]));

/** Whether `buyerPubkey` is the key that registered, not one written into the row afterwards. */
export function hasSealedBuyer(row: {
  id: string;
  buyerPubkey: string | null;
  buyerMac: string | null;
}): boolean {
  if (row.buyerPubkey === null) return false;
  if (row.buyerMac === null) return plaintextAllowed();
  return matchesDigest(row.buyerMac, "payment-buyer", JSON.stringify([row.id, row.buyerPubkey]));
}

/** 128 bits, hex, after the `<key id>:` of a digest. */
const tokenOf = (digest: string) => digest.split(":")[1].slice(0, 32);

/**
 * The read capability in a payment's link (`link-pin.ts`): who has it reads the order. Derived from the
 * at-rest key, so a copy of the database does not contain it.
 */
export const paymentAccessToken = (paymentId: string) =>
  tokenOf(keyedDigest("payment-access", paymentId));

/** Whether `token` is the payment's, under any key of the keyring (constant time). */
export function isPaymentAccessToken(paymentId: string, token: string | null): boolean {
  if (!token || !/^[0-9a-f]{32}$/.test(token)) return false;
  return keyedDigests("payment-access", paymentId).some((digest) =>
    timingSafeEqual(Buffer.from(tokenOf(digest)), Buffer.from(token))
  );
}

/** Case and surrounding spaces do not count in a search. */
const normalReference = (merchantPubkey: string, reference: string) =>
  JSON.stringify([merchantPubkey, reference.normalize("NFKC").trim().toLowerCase()]);

/** The blind index of a reference: equal for equal references of one merchant, and only of one. */
export const referenceIndex = (merchantPubkey: string, reference: string) =>
  keyedDigest("payment-reference", normalReference(merchantPubkey, reference));

/** What `reference_index` may hold for a searched reference, under any key of the keyring. */
export const referenceIndexes = (merchantPubkey: string, reference: string) =>
  keyedDigests("payment-reference", normalReference(merchantPubkey, reference));
