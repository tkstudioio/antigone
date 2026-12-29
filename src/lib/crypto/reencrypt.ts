// No `server-only` import: run by `scripts/reencrypt-secrets.ts` through tsx.
import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { SEALED_MODELS, boundTo, sealedContext, type SealedModel } from "@/db/sealed-columns";
import {
  PAYMENT_QUOTE_FIELDS,
  PAYMENT_TERMS_FIELDS,
  buyerMac,
  hasSealedBuyer,
  hasSealedTerms,
  paymentQuoteMac,
  paymentTermsMac,
  referenceIndex,
  sealedAmounts,
  type SealedTerms,
} from "./payment-seal";
import {
  decryptString,
  encryptString,
  isCurrentSeal,
  isSealed,
  openValue,
  sealValue,
  storedFormat,
  webhookSecretContext,
} from "./symmetric";

export type ReencryptReport = {
  /** Stored webhook secrets. */
  total: number;
  /** Already in the current format, with the current key. */
  current: number;
  /** Rewritten (or, in a dry run, that would be). */
  reencrypted: number;
  /** Changed by somebody else meanwhile (e.g. rotated): run again. */
  changed: number;
  /** Merchants whose secret no key of the keyring opens in their row. */
  unreadable: string[];
  /**
   * Merchants with a legacy (v1) secret that another merchant has too: v1 was not bound to its row,
   * so one may have been copied. Left alone: rotate those secrets.
   */
  duplicated: string[];
};

/**
 * Rewrites every stored webhook secret with the current `AT_REST_KEY` and the current format. Each
 * write is a compare-and-set on the value read, so a rotation in between is never undone, and
 * running it again is a no-op. Never logs or returns a secret.
 */
export async function reencryptWebhookSecrets(
  db: PrismaClient,
  { apply }: { apply: boolean }
): Promise<ReencryptReport> {
  const rows = await db.merchant.findMany({
    where: { webhookSecretEnc: { not: null } },
    select: { pubkey: true, webhookSecretEnc: true },
    orderBy: { pubkey: "asc" },
  });
  const report: ReencryptReport = {
    total: rows.length,
    current: 0,
    reencrypted: 0,
    changed: 0,
    unreadable: [],
    duplicated: [],
  };

  const readable: { pubkey: string; stored: string; secret: string; digest: string }[] = [];
  const owners = new Map<string, number>();
  for (const { pubkey, webhookSecretEnc } of rows) {
    const stored = webhookSecretEnc!;
    try {
      const secret = decryptString(stored, webhookSecretContext(pubkey), { allowV1: true });
      const digest = createHash("sha256").update(secret).digest("hex");
      readable.push({ pubkey, stored, secret, digest });
      owners.set(digest, (owners.get(digest) ?? 0) + 1);
    } catch {
      report.unreadable.push(pubkey);
    }
  }

  for (const { pubkey, stored, secret, digest } of readable) {
    const format = storedFormat(stored);
    if (format === "current") {
      report.current++;
    } else if (format === "v1" && owners.get(digest)! > 1) {
      report.duplicated.push(pubkey);
    } else if (!apply) {
      report.reencrypted++;
    } else {
      const { count } = await db.merchant.updateMany({
        where: { pubkey, webhookSecretEnc: stored },
        data: { webhookSecretEnc: encryptString(secret, webhookSecretContext(pubkey)) },
      });
      if (count === 1) report.reencrypted++;
      else report.changed++;
    }
  }
  return report;
}

export type SealReport = {
  table: string;
  rows: number;
  /** Nothing to do. */
  current: number;
  /** Rows rewritten (or, in a dry run, that would be). */
  resealed: number;
  /** Changed by somebody else meanwhile: run again. */
  changed: number;
  /** Rows with a value no key opens in its place. */
  unreadable: string[];
  /** Rows that were plaintext and are not any more, or in a dry run would not be (`adoptPlaintext`). */
  adopted: string[];
  /** Rows with plaintext, or a payment without a seal, left alone (no `adoptPlaintext`). */
  plaintext: string[];
  /** Payments whose terms are not the sealed ones: somebody changed them. Never repaired. */
  altered: string[];
};

type Row = Record<string, unknown>;
/** The few operations used here, the same on every model. */
type Table = {
  findMany(args: object): Promise<Row[]>;
  updateMany(args: object): Promise<{ count: number }>;
};

const PAGE = 200;

class Skip extends Error {
  constructor(readonly why: "unreadable" | "plaintext" | "altered") {
    super(why);
  }
}

/** What must be written to a row, or null when it is current. Throws {@link Skip}. */
function resealed(name: string, model: SealedModel, row: Row, adoptPlaintext: boolean): Row | null {
  // Unsealed, yet with encrypted terms: put together by hand, not a row from before the columns.
  if (name === "Payment" && row.termsMac === null) {
    const terms = PAYMENT_TERMS_FIELDS.map((field) => row[field]);
    if (terms.some((v) => typeof v === "string" && isSealed(v))) throw new Skip("altered");
  }
  const patch: Row = {};
  const open: Row = { ...row };
  for (const field of Object.keys(model.columns)) {
    const stored = row[field] as string | null;
    if (stored === null) continue;
    if (!isSealed(stored) && !adoptPlaintext) throw new Skip("plaintext");
    const context = sealedContext(model, row, field);
    let text: string;
    try {
      text = openValue(stored, context, { allowPlaintext: adoptPlaintext });
    } catch {
      throw new Skip("unreadable");
    }
    open[field] = text;
    if (!isCurrentSeal(stored)) patch[field] = sealValue(text, context);
  }
  if (name === "Payment") {
    const terms = open as unknown as SealedTerms;
    const mac = row.termsMac as string | null;
    // A priced payment can only be newer than the seals: one without is never adopted.
    if (mac === null && terms.currency !== null) throw new Skip("altered");
    // Sealing a row that has no seal vouches for whatever is in it: only when asked to.
    if (mac === null && !adoptPlaintext) throw new Skip("plaintext");
    if (mac !== null && !hasSealedTerms(terms)) throw new Skip("altered");
    const buyer = row as { id: string; buyerPubkey: string | null; buyerMac: string | null };
    if (buyer.buyerPubkey !== null && !(adoptPlaintext && buyer.buyerMac === null)) {
      if (!hasSealedBuyer(buyer)) throw new Skip("altered");
    }
    const expected = {
      buyerMac: buyer.buyerPubkey === null ? null : buyerMac(buyer.id, buyer.buyerPubkey),
      termsMac: paymentTermsMac(terms),
      // Only of a priced payment whose buyer registered, and only as `hasSealedTerms` found it.
      quoteMac:
        terms.currency === null || terms.quoteMac === null
          ? terms.quoteMac
          : paymentQuoteMac({ id: terms.id, ...sealedAmounts(terms), rate: String(terms.rate) }),
      referenceIndex:
        terms.reference === null ? null : referenceIndex(terms.merchantPubkey, terms.reference),
    };
    for (const [field, value] of Object.entries(expected)) {
      if (row[field] !== value) patch[field] = value;
    }
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * Rewrites the sealed columns (`src/db/sealed-columns.ts`), the reference index and the payment seals with
 * the current `AT_REST_KEY`. `db` is the RAW client. `adoptPlaintext` also encrypts plaintext values and seals
 * unsealed payments: once, for a database from before the sealed columns. Each write is a compare-and-set on
 * everything read, so a concurrent change is never undone, and running it again is a no-op.
 */
export async function resealColumns(
  db: PrismaClient,
  { apply, adoptPlaintext }: { apply: boolean; adoptPlaintext: boolean }
): Promise<SealReport[]> {
  const reports: SealReport[] = [];
  for (const [name, model] of Object.entries(SEALED_MODELS)) {
    const table = db[(name[0].toLowerCase() + name.slice(1)) as "payment"] as unknown as Table;
    const extra =
      name === "Payment"
        ? [
            ...new Set([...PAYMENT_TERMS_FIELDS, ...PAYMENT_QUOTE_FIELDS]),
            "termsMac",
            "referenceIndex",
            "buyerPubkey",
            "buyerMac",
            "contractAddress",
          ]
        : [];
    // `updatedAt` means something to the disputes page: a rewrite keeps it.
    const kept = name === "Payment" || name === "Merchant" ? ["updatedAt"] : [];
    const fields = [
      ...new Set([...boundTo(model), ...Object.keys(model.columns), ...extra, ...kept]),
    ];
    const report: SealReport = {
      table: model.table,
      rows: 0,
      current: 0,
      resealed: 0,
      changed: 0,
      unreadable: [],
      adopted: [],
      plaintext: [],
      altered: [],
    };
    for (let after: string | null = null; ;) {
      const rows: Row[] = await table.findMany({
        select: Object.fromEntries(fields.map((field) => [field, true])),
        where: after === null ? {} : { [model.key]: { gt: after } },
        orderBy: { [model.key]: "asc" },
        take: PAGE,
      });
      for (const row of rows) {
        const key = row[model.key] as string;
        after = key;
        report.rows++;
        let patch: Row | null;
        try {
          patch = resealed(name, model, row, adoptPlaintext);
        } catch (error) {
          if (!(error instanceof Skip)) throw error;
          report[error.why].push(key);
          continue;
        }
        const wasPlain = Object.keys(model.columns).some(
          (field) => typeof row[field] === "string" && !isSealed(row[field])
        );
        if (!patch) {
          report.current++;
        } else if (!apply) {
          report.resealed++;
          if (wasPlain) report.adopted.push(key);
        } else {
          const { count } = await table.updateMany({
            where: row,
            data: { ...patch, ...Object.fromEntries(kept.map((field) => [field, row[field]])) },
          });
          if (count === 1) {
            report.resealed++;
            if (wasPlain) report.adopted.push(key);
          } else {
            report.changed++;
          }
        }
      }
      if (rows.length < PAGE) break;
    }
    reports.push(report);
  }
  return reports;
}
