import * as z from "zod";

/** Most transaction ids one lookup may carry (the wallet asks for a page of history at a time). */
export const WALLET_LOOKUP_MAX_TXIDS = 100;

const txidSchema = z.string().regex(/^[0-9a-f]{64}$/, "Must be a transaction id");

/**
 * Query of `GET /api/merchant/wallet/payments`: a comma-separated list of transaction ids (lower
 * case hex), at most {@link WALLET_LOOKUP_MAX_TXIDS}.
 */
export const walletPaymentsQuerySchema = z.object({
  txids: z
    .string()
    .transform((value) => [...new Set(value.split(",").filter(Boolean))])
    .pipe(z.array(txidSchema).min(1).max(WALLET_LOOKUP_MAX_TXIDS)),
});

export type WalletPaymentsQuery = z.infer<typeof walletPaymentsQuerySchema>;
