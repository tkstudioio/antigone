// NOTE: no `server-only` import, like `symmetric.ts`: `scripts/reencrypt-secrets.ts` runs it through tsx.
//
// What of a payment is frozen at creation, sealed with a key the database does not have, so a row
// rewritten by somebody who can only write to the database is refused (docs/data.md#sealed-payments).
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
  amount: number;
  fee: number;
  feeBps: number;
  nonce: string;
  description: string;
  items: string | null;
  reference: string | null;
  successUrl: string | null;
  cancelUrl: string | null;
  /** The signed fee settings the payment was created with. */
  feeActionId: number | null;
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
  "feeActionId",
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
  feeActionId: true,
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

export type SealedTerms = PaymentTerms & { termsMac: string | null };

/**
 * Whether the row is the one its creation sealed. A row without a seal is not (removing it must not help),
 * except while `AT_REST_ALLOW_PLAINTEXT` is on; nor is one with a term that does not open.
 */
export function hasSealedTerms(row: SealedTerms): boolean {
  try {
    if (row.termsMac !== null) return matchesTermsMac(row, row.termsMac);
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
