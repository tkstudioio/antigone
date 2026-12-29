import { Prisma, type PrismaClient } from "@prisma/client";
import {
  PAYMENT_QUOTE_FIELDS,
  PAYMENT_TERMS_FIELDS,
  buyerMac,
  paymentTermsMac,
  referenceIndex,
  type PaymentTerms,
} from "@/lib/crypto/payment-seal";
import {
  AtRestError,
  UNREADABLE,
  isSealed,
  openValue,
  plaintextAllowed,
  sealValue,
  wellFormed,
  type SecretContext,
} from "@/lib/crypto/symmetric";

// The columns encrypted at rest (docs/data.md#encryption-at-rest), and the one place that encrypts and
// decrypts them: an extension of the Prisma client, so no call site can forget. No `server-only` import:
// scripts use the client too.

export type SealedModel = {
  table: string;
  /** The unique column that names the row: known before the insert, never updated. */
  key: string;
  /** The columns that say whose row it is, never updated: moved to another owner it does not open. */
  owner: string[];
  /** Client field to column name. */
  columns: Record<string, string>;
};

export const SEALED_MODELS: Record<string, SealedModel> = {
  Account: { table: "account", key: "pubkey", owner: [], columns: { username: "username" } },
  Merchant: {
    table: "merchant",
    key: "pubkey",
    owner: [],
    columns: {
      displayName: "display_name",
      webhookUrl: "webhook_url",
      defaultSuccessUrl: "default_success_url",
      defaultCancelUrl: "default_cancel_url",
    },
  },
  ApiKey: {
    table: "api_key",
    key: "prefix",
    owner: ["merchantPubkey"],
    columns: { hash: "hash" },
  },
  SignedAction: {
    table: "signed_action",
    key: "nonce",
    owner: ["pubkey", "path"],
    columns: { body: "body" },
  },
  Payment: {
    table: "payment",
    key: "id",
    owner: ["merchantPubkey"],
    columns: {
      nonce: "nonce",
      description: "description",
      items: "items",
      metadata: "metadata",
      reference: "reference",
      successUrl: "success_url",
      cancelUrl: "cancel_url",
      requestHash: "request_hash",
      disputeReason: "dispute_reason",
    },
  },
  WebhookEvent: {
    table: "webhook_event",
    key: "id",
    owner: ["paymentId"],
    columns: { payload: "payload" },
  },
};

type Data = Record<string, unknown>;

/** The columns a ciphertext of `model` is bound to. */
export const boundTo = (model: SealedModel): string[] => [...model.owner, model.key];

export const sealedContext = (model: SealedModel, row: Data, field: string): SecretContext => [
  model.table,
  ...boundTo(model).map((name) => row[name] as string),
  model.columns[field],
];

const NESTED_WRITES = [
  "create",
  "createMany",
  "connectOrCreate",
  "update",
  "updateMany",
  "upsert",
] as const;

/** Prisma does not run extensions on nested writes: one would store plaintext, so none is allowed. */
function assertNoNestedWrites(model: string, data: Data) {
  for (const [field, value] of Object.entries(data)) {
    if (value === null || typeof value !== "object") continue;
    if (NESTED_WRITES.some((op) => op in value)) {
      throw new Error(
        `${model}.${field}: nested writes skip the column encryption, write it apart`
      );
    }
  }
}

/** The sealed fields as they will be read back. */
function normalized(name: string, data: Data): Data {
  const clean = { ...data };
  for (const field of Object.keys(SEALED_MODELS[name]?.columns ?? {})) {
    const value = data[field];
    if (typeof value === "string") clean[field] = wellFormed(value);
  }
  return clean;
}

/** `row`: where the columns the values are bound to are found. */
function sealFields(name: string, data: Data, row: Data | undefined): Data {
  assertNoNestedWrites(name, data);
  const model = SEALED_MODELS[name];
  if (!model) return data;
  const sealed = { ...data };
  for (const field of Object.keys(model.columns)) {
    const value = data[field];
    if (value === undefined || value === null) continue;
    // Never the value: this may end in a log.
    if (typeof value !== "string") throw new Error(`${name}.${field} takes a plain string`);
    const missing = boundTo(model).find((bound) => typeof row?.[bound] !== "string");
    if (missing) throw new Error(`Writing ${name}.${field} needs \`${missing}\` of the one row`);
    sealed[field] = sealValue(value, sealedContext(model, row!, field));
  }
  return sealed;
}

/** The seal of the buyer, written with its key. */
function withBuyerMac(data: Data, id: unknown): Data {
  if (typeof data.buyerPubkey !== "string") return {};
  if (typeof id !== "string") throw new Error("Writing Payment.buyerPubkey needs `id`");
  return { buyerMac: buyerMac(id, data.buyerPubkey) };
}

function createData(name: string, given: Data): Data {
  const data = normalized(name, given);
  const sealed = sealFields(name, data, data);
  if (name !== "Payment") return sealed;
  const terms = data as PaymentTerms;
  return {
    ...sealed,
    ...withBuyerMac(data, data.id),
    termsMac: paymentTermsMac(terms),
    referenceIndex:
      terms.reference == null ? null : referenceIndex(terms.merchantPubkey, terms.reference),
  };
}

/**
 * The one update that writes a term: the registration of a priced payment, which gives it its sats, the
 * rate they come from and their seal at once, and only while it has no buyer: it leaves `created` with them.
 */
function isRegistrationQuote(data: Data, where: Data | undefined): boolean {
  const currency = where?.currency as { not?: unknown } | null | undefined;
  return (
    where?.status === "created" &&
    currency?.not === null &&
    typeof data.status === "string" &&
    data.status !== "created" &&
    PAYMENT_QUOTE_FIELDS.every((f) => typeof data[f] === "number" || typeof data[f] === "string")
  );
}

function assertTermsKept(data: Data, where: Data | undefined) {
  const written = [...PAYMENT_TERMS_FIELDS, ...PAYMENT_QUOTE_FIELDS].filter(
    (field) => data[field] !== undefined
  );
  if (written.length === 0) return;
  const quoted: readonly string[] = PAYMENT_QUOTE_FIELDS;
  if (written.every((f) => quoted.includes(f)) && isRegistrationQuote(data, where)) return;
  throw new Error("The terms of a payment are frozen at creation");
}

function updateData(name: string, given: Data, where: Data | undefined): Data {
  const data = normalized(name, given);
  if (name === "Payment") assertTermsKept(data, where);
  const model = SEALED_MODELS[name];
  // What a value is bound to cannot change: what is stored would no longer open.
  const moved = model && boundTo(model).find((bound) => data[bound] !== undefined);
  if (moved) throw new Error(`${name}.${moved} cannot be updated`);
  const sealed = sealFields(name, data, where);
  return name === "Payment" ? { ...sealed, ...withBuyerMac(data, where?.id) } : sealed;
}

type WriteArgs = { data?: Data | Data[]; create?: Data; update?: Data; where?: Data };

export function sealArgs(name: string, operation: string, args: WriteArgs): WriteArgs {
  switch (operation) {
    case "create":
      return { ...args, data: createData(name, args.data as Data) };
    case "createMany":
    case "createManyAndReturn":
      return { ...args, data: [args.data as Data | Data[]].flat().map((d) => createData(name, d)) };
    case "update":
    case "updateMany":
    case "updateManyAndReturn":
      return { ...args, data: updateData(name, args.data as Data, args.where) };
    case "upsert":
      return {
        ...args,
        create: createData(name, args.create!),
        update: updateData(name, args.update!, args.where),
      };
    default:
      return args;
  }
}

const TERMS = new Set<string>(PAYMENT_TERMS_FIELDS);

/**
 * A payment's terms are encrypted when the row is sealed, never one without the other: while plaintext is
 * accepted, an encrypted term in an unsealed row (or the reverse) was put there by hand.
 */
function assertNotMixed(row: Data, stored: string, context: SecretContext) {
  if (plaintextAllowed() && isSealed(stored) !== (row.termsMac !== null)) {
    throw new AtRestError("encrypted and plaintext terms in one row", context);
  }
}

/**
 * Decrypts what a query names in its `select`, and of a whole row only the fields somebody reads: a column
 * nobody asks for costs nothing.
 */
const openers = (lenient: boolean) =>
  Object.fromEntries(
    Object.entries(SEALED_MODELS).map(([name, model]) => [
      name[0].toLowerCase() + name.slice(1),
      Object.fromEntries(
        Object.keys(model.columns).map((field) => {
          const isTerm = name === "Payment" && TERMS.has(field);
          const needs = [...boundTo(model), field, ...(isTerm ? ["termsMac"] : [])];
          const compute = (row: Data) => {
            const stored = row[field] as string | null;
            if (stored === null) return null;
            const context = sealedContext(model, row, field);
            try {
              if (isTerm) assertNotMixed(row, stored, context);
              return openValue(stored, context);
            } catch (error) {
              if (!lenient || !(error instanceof AtRestError)) throw error;
              console.error("[at-rest]", error.message);
              return UNREADABLE;
            }
          };
          return [field, { needs: Object.fromEntries(needs.map((n) => [n, true])), compute }];
        })
      ),
    ])
  );

const extension = (lenient: boolean) =>
  Prisma.defineExtension({
    name: "sealed-columns",
    query: {
      $allModels: {
        $allOperations: ({ model, operation, args, query }) =>
          query(sealArgs(model, operation, args as WriteArgs) as typeof args),
      },
    },
    result: openers(lenient) as object,
  });

/**
 * The client with the listed columns encrypted on write and decrypted on access. A value that does not open
 * throws `AtRestError`, or with `lenient` reads as `UNREADABLE` and is logged. The cast is exact: a string
 * column stays a string (or null).
 */
export const withSealedColumns = (client: PrismaClient, { lenient = false } = {}) =>
  client.$extends(extension(lenient)) as unknown as PrismaClient;
