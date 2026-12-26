// NOTE: no `server-only` import, like `symmetric.ts`: `scripts/reencrypt-secrets.ts` runs it through tsx.
//
// What of a payment is frozen at creation, sealed with a key the database does not have, so a row
// rewritten by somebody who can only write to the database is refused (docs/data.md#sealed-payments).
import { keyedDigest, keyedDigests, matchesDigest, plaintextAllowed } from "./symmetric";

/** Everything frozen at creation, as stored (after decryption). */
export type PaymentTerms = {
  id: string;
  merchantPubkey: string;
  amount: number;
  fee: number;
  feeBps: number;
  nonce: string;
  description: string;
  items: string | null;
  reference: string | null;
  successUrl: string | null;
  cancelUrl: string | null;
};

/** The columns behind {@link PaymentTerms} other than the id: never updated. */
export const PAYMENT_TERMS_FIELDS = [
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
] as const satisfies readonly (keyof PaymentTerms)[];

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
  termsMac: true,
} as const;

const termsText = (terms: PaymentTerms) =>
  JSON.stringify([terms.id, ...PAYMENT_TERMS_FIELDS.map((field) => terms[field] ?? null)]);

export const paymentTermsMac = (terms: PaymentTerms) =>
  keyedDigest("payment-terms", termsText(terms));

export const matchesTermsMac = (terms: PaymentTerms, mac: string) =>
  matchesDigest(mac, "payment-terms", termsText(terms));

/** The stored terms of a payment are not the ones it was created with (409). */
export class PaymentAlteredError extends Error {
  constructor(readonly paymentId: string) {
    super("This payment's record was changed after it was created: it cannot be used");
    this.name = "PaymentAlteredError";
  }
}

/**
 * Throws {@link PaymentAlteredError} unless the row is the one its creation sealed. A row without a seal
 * is refused too (removing it must not help), except while `AT_REST_ALLOW_PLAINTEXT` is on.
 */
export function assertPaymentTerms(row: PaymentTerms & { termsMac: string | null }): void {
  if (row.termsMac === null && plaintextAllowed()) return;
  if (row.termsMac !== null && matchesTermsMac(row, row.termsMac)) return;
  console.error("[payments] the stored terms do not match their seal", row.id);
  throw new PaymentAlteredError(row.id);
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
