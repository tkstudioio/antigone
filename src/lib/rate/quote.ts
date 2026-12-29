// One price as DIA signs it: an EIP-712 `OracleIntent` of its registry on DIA Lasernet. Everything
// but the quote itself is fixed here, so whoever carries it can change nothing and add no key.
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { z } from "zod";

const REGISTRY = "5612599cf48032d7428399d5fcb99edcc75c06a7";
const CHAIN_ID = BigInt(1050);
const DOMAIN_NAME = "DIA Oracle";
const DOMAIN_VERSION = "1.0";
const INTENT_TYPE = "OracleUpdate";
const INTENT_VERSION = "1.0";
const INTENT_SOURCE = "DIA Oracle";

const uint256String = z
  .string()
  // `abort`: the next check would throw on text that is no integer.
  .regex(/^\d{1,78}$/, { abort: true })
  .refine((digits) => BigInt(digits) < BigInt(1) << BigInt(256));
const unixSeconds = z.number().int().nonnegative();

export const quoteSchema = z.object({
  symbol: z.enum(["BTC/USD", "EUR/USD"]),
  /** 18 decimals. */
  price: uint256String,
  timestamp: unixSeconds,
  nonce: uint256String,
  expiry: unixSeconds,
  /** r||s; the recovery byte of the chain's signature is not kept. */
  signature: z.string().regex(/^[0-9a-fA-F]{128}$/),
});

export type SignedQuote = z.infer<typeof quoteSchema>;
export type RateSymbol = SignedQuote["symbol"];
/** `validUntil` (unix s) retires a key: it verifies nothing from that second on. */
export type RateSigner = { pubkey: string; validUntil?: number };

/** DIA's signing keys. They alternate on every symbol. */
export const RATE_SIGNERS: readonly RateSigner[] = [
  { pubkey: "02b79a8537202478fb5285c4b580d32160471c2671ad8cc0711f9dd8c88f962277" },
  { pubkey: "03fb74e0b3dc502fa43e71e8b56cbf30a8ea5142356aed445f267a85a615ff0da4" },
];

/** The pinned keys, plus the key of the tests' own oracle, which a production build ignores. */
export function signersInUse(): readonly RateSigner[] {
  // Both variables are read by their full name: Next inlines them into the browser bundle.
  const testKey = process.env.NEXT_PUBLIC_TEST_RATE_SIGNER;
  if (process.env.NODE_ENV === "production" || !testKey) return RATE_SIGNERS;
  return [...RATE_SIGNERS, { pubkey: testKey }];
}

const hashText = (text: string) => keccak_256(utf8ToBytes(text));
/** A uint256, or an address or bytes32 value, as its 32 byte word. */
const word = (value: bigint) => hexToBytes(value.toString(16).padStart(64, "0"));

const DOMAIN_HASH = keccak_256(
  concatBytes(
    hashText(
      "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract,bytes32 salt)"
    ),
    hashText(DOMAIN_NAME),
    hashText(DOMAIN_VERSION),
    word(CHAIN_ID),
    word(BigInt(`0x${REGISTRY}`)),
    word(BigInt(0))
  )
);
const INTENT_TYPE_HASH = hashText(
  "OracleIntent(string intentType,string version,uint256 chainId,uint256 nonce,uint256 expiry,string symbol,uint256 price,uint256 timestamp,string source)"
);

export function quoteDigest(quote: SignedQuote): Uint8Array {
  const structHash = keccak_256(
    concatBytes(
      INTENT_TYPE_HASH,
      hashText(INTENT_TYPE),
      hashText(INTENT_VERSION),
      word(CHAIN_ID),
      word(BigInt(quote.nonce)),
      word(BigInt(quote.expiry)),
      hashText(quote.symbol),
      word(BigInt(quote.price)),
      word(BigInt(quote.timestamp)),
      hashText(INTENT_SOURCE)
    )
  );
  return keccak_256(concatBytes(Uint8Array.of(0x19, 0x01), DOMAIN_HASH, structHash));
}

/**
 * Whether one of `signers`, not yet retired at `atSec`, signed this quote. It says nothing about the
 * quote's age or expiry relative to `atSec`: that is `verifyRate`'s. Never throws.
 */
export function verifyQuote(
  quote: SignedQuote,
  atSec: number,
  signers: readonly RateSigner[] = signersInUse()
): boolean {
  const parsed = quoteSchema.safeParse(quote);
  if (!parsed.success) return false;
  const { price, timestamp, expiry, signature } = parsed.data;
  if (BigInt(price) === BigInt(0) || timestamp > expiry) return false;
  const digest = quoteDigest(parsed.data);
  return signers.some(({ pubkey, validUntil }) => {
    if (validUntil !== undefined && atSec >= validUntil) return false;
    try {
      return secp256k1.verify(hexToBytes(signature), digest, hexToBytes(pubkey), {
        prehash: false,
        lowS: false,
      });
    } catch {
      // A key that is no curve point.
      return false;
    }
  });
}
