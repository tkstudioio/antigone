import { Prisma, type PrismaClient } from "@prisma/client";
import {
  PAYMENT_TERMS_FIELDS,
  paymentTermsMac,
  referenceIndex,
  type PaymentTerms,
} from "@/lib/crypto/payment-seal";
import { openValue, sealValue, type SecretContext } from "@/lib/crypto/symmetric";

// The columns encrypted at rest (docs/data.md#encryption-at-rest), and the one place that encrypts and
// decrypts them: an extension of the Prisma client, so no call site can forget. No `server-only` import:
// scripts use the client too.

export type SealedModel = {
  table: string;
  /** The unique column the ciphertext is bound to: known before the insert, never updated. */
  key: string;
  /** Client field to column name. */
  columns: Record<string, string>;
};

export const SEALED_MODELS: Record<string, SealedModel> = {
  Account: { table: "account", key: "pubkey", columns: { username: "username" } },
  Merchant: {
    table: "merchant",
    key: "pubkey",
    columns: {
      displayName: "display_name",
      webhookUrl: "webhook_url",
      defaultSuccessUrl: "default_success_url",
      defaultCancelUrl: "default_cancel_url",
    },
  },
  SignedAction: { table: "signed_action", key: "nonce", columns: { body: "body" } },
  Payment: {
    table: "payment",
    key: "id",
    columns: {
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
  WebhookEvent: { table: "webhook_event", key: "id", columns: { payload: "payload" } },
};

export const sealedContext = (model: SealedModel, row: string, field: string): SecretContext => [
  model.table,
  row,
  model.columns[field],
];

type Data = Record<string, unknown>;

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

function sealFields(name: string, data: Data, row: unknown): Data {
  assertNoNestedWrites(name, data);
  const model = SEALED_MODELS[name];
  if (!model) return data;
  const sealed = { ...data };
  for (const field of Object.keys(model.columns)) {
    const value = data[field];
    if (value === undefined || value === null) continue;
    // Never the value: this may end in a log.
    if (typeof value !== "string") throw new Error(`${name}.${field} takes a plain string`);
    if (typeof row !== "string") {
      throw new Error(`Writing ${name}.${field} needs \`${model.key}\` to name the one row`);
    }
    sealed[field] = sealValue(value, sealedContext(model, row, field));
  }
  return sealed;
}

function createData(name: string, data: Data): Data {
  const sealed = sealFields(name, data, data[SEALED_MODELS[name]?.key ?? ""]);
  if (name !== "Payment") return sealed;
  const terms = data as PaymentTerms;
  return {
    ...sealed,
    termsMac: paymentTermsMac(terms),
    referenceIndex:
      terms.reference == null ? null : referenceIndex(terms.merchantPubkey, terms.reference),
  };
}

function updateData(name: string, data: Data, where: Data | undefined): Data {
  if (name === "Payment" && PAYMENT_TERMS_FIELDS.some((field) => data[field] !== undefined)) {
    throw new Error("The terms of a payment are frozen at creation");
  }
  const key = SEALED_MODELS[name]?.key;
  // A row bound to its key cannot change it: what is stored would no longer open.
  if (key && data[key] !== undefined) throw new Error(`${name}.${key} cannot be updated`);
  return sealFields(name, data, key ? where?.[key] : undefined);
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

/**
 * Decrypts what a query names in its `select`, and of a whole row only the fields somebody reads: a column
 * nobody asks for costs nothing.
 */
const openers = Object.fromEntries(
  Object.entries(SEALED_MODELS).map(([name, model]) => [
    name[0].toLowerCase() + name.slice(1),
    Object.fromEntries(
      Object.keys(model.columns).map((field) => [
        field,
        {
          needs: { [model.key]: true, [field]: true },
          compute: (row: Data) => {
            const stored = row[field] as string | null;
            return stored === null
              ? null
              : openValue(stored, sealedContext(model, row[model.key] as string, field));
          },
        },
      ])
    ),
  ])
);

const extension = Prisma.defineExtension({
  name: "sealed-columns",
  query: {
    $allModels: {
      $allOperations: ({ model, operation, args, query }) =>
        query(sealArgs(model, operation, args as WriteArgs) as typeof args),
    },
  },
  result: openers as object,
});

/**
 * The client with the listed columns encrypted on write and decrypted on access. The cast is exact: a
 * string column stays a string (or null).
 */
export const withSealedColumns = (client: PrismaClient) =>
  client.$extends(extension) as unknown as PrismaClient;
