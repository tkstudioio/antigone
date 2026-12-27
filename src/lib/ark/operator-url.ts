// Apart from `operator.ts` so that `next.config.ts` can read it without loading the SDK.

/**
 * The Arkade operator's URL. `NEXT_PUBLIC_` so the buyer's browser reads the same value as the
 * server: `config.ts` env reads are `undefined` client-side. The property access must stay
 * literal for Next to inline it.
 */
export const OPERATOR_URL =
  process.env.NEXT_PUBLIC_ARK_OPERATOR_URL || "https://mutinynet.arkade.sh";
