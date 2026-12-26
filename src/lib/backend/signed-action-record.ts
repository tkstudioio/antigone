import "server-only";

import type { Prisma } from "@prisma/client";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { UNREADABLE } from "@/lib/crypto/symmetric";

/** Prisma `select` for the fields of a `SignedAction` the API returns as verifiable evidence. */
export const SIGNED_ACTION_SELECT = {
  id: true,
  pubkey: true,
  audience: true,
  method: true,
  path: true,
  ts: true,
  nonce: true,
  bodySha256: true,
  body: true,
  signature: true,
} satisfies Prisma.SignedActionSelect;

type SignedActionRow = Prisma.SignedActionGetPayload<{ select: typeof SIGNED_ACTION_SELECT }>;

/**
 * Serialize a persisted signed action for the API (`ts` BigInt → number). Clients re-verify it with
 * `verifySignedAction` (`src/lib/auth/verify-signed-action.ts`) and read values from its body.
 */
export function toSignedActionRecord(
  row: SignedActionRow | null | undefined
): SignedActionRecord | null {
  if (!row) return null;
  return {
    id: row.id,
    pubkey: row.pubkey,
    audience: row.audience,
    method: row.method,
    path: row.path,
    ts: Number(row.ts),
    nonce: row.nonce,
    bodySha256: row.bodySha256,
    // A body that does not open is a missing one: whoever verifies the record says so.
    body: row.body === UNREADABLE ? null : row.body,
    signature: row.signature,
  };
}

/**
 * The record only when it is an action of this signer on this path, else null. The ids that point at signed
 * actions can be changed by whoever writes to the database: without this, pointing one at somebody else's
 * action would have its body decrypted and handed out.
 */
export function actionOf(
  record: SignedActionRecord | null,
  expected: { pubkey?: string; method: string; path: string }
): SignedActionRecord | null {
  const { pubkey, method, path } = expected;
  if (!record || record.method !== method || record.path !== path) return null;
  return pubkey === undefined || record.pubkey === pubkey ? record : null;
}
