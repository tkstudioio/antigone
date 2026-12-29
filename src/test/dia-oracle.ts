// A stand-in for DIA's registry: quotes signed with a test key, answered as its RPC does, so no test
// reaches the network. Stub `NEXT_PUBLIC_TEST_RATE_SIGNER` with `TEST_RATE_PUBKEY` to trust them.
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { quoteDigest, type RateSymbol, type SignedQuote } from "@/lib/rate/quote";

// Constant: a browser run inlines the public half in the dev bundle, which its build directory keeps from
// one run to the next. It signs nothing real: only a non-production app can be told to trust it.
const testKey = new Uint8Array(32).fill(7);
export const TEST_RATE_PUBKEY = bytesToHex(secp256k1.getPublicKey(testKey));

const E18 = BigInt("1000000000000000000");
const PRICES: Record<RateSymbol, bigint> = {
  "BTC/USD": BigInt(50_000) * E18,
  "EUR/USD": (BigInt(11) * E18) / BigInt(10),
};

export function testQuote(
  symbol: RateSymbol,
  timestamp = Math.floor(Date.now() / 1000),
  expiry = timestamp + 3600,
  /** Dollars with 18 decimals. */
  price = PRICES[symbol]
): SignedQuote {
  const quote = {
    symbol,
    price: String(price),
    timestamp,
    nonce: "1",
    expiry,
    signature: "",
  };
  const signature = secp256k1.sign(quoteDigest(quote), testKey, { prehash: false });
  return { ...quote, signature: bytesToHex(signature) };
}

const word = (value: bigint | number) => value.toString(16).padStart(64, "0");
/** A length word and the bytes, padded to whole words. */
const dynamic = (bytes: Uint8Array) =>
  word(bytes.length) + bytesToHex(bytes).padEnd(Math.ceil(bytes.length / 32) * 64, "0");

/** `getLatestIntentByType`'s answer: one offset, then the tuple with its own relative offsets. */
export function encodeAnswer(quote: SignedQuote): string {
  const tails = [
    dynamic(utf8ToBytes("OracleUpdate")),
    dynamic(utf8ToBytes("1.0")),
    dynamic(utf8ToBytes(quote.symbol)),
    dynamic(utf8ToBytes("DIA Oracle")),
    dynamic(hexToBytes(`${quote.signature}1b`)),
  ];
  let next = 11 * 32;
  const offsets = tails.map((tail) => {
    const at = next;
    next += tail.length / 2;
    return word(at);
  });
  const [intentType, version, symbol, source, signature] = offsets;
  const head = [
    intentType,
    version,
    word(1050),
    word(BigInt(quote.nonce)),
    word(quote.expiry),
    symbol,
    word(BigInt(quote.price)),
    word(quote.timestamp),
    source,
    signature,
    word(1),
  ];
  return `0x${word(32)}${head.join("")}${tails.join("")}`;
}

/** The symbol an `eth_call` asks for. */
export function askedSymbol(init?: RequestInit): RateSymbol {
  const { data } = JSON.parse(String(init?.body)).params[0];
  return data.includes(bytesToHex(utf8ToBytes("EUR/USD"))) ? "EUR/USD" : "BTC/USD";
}

export const rpcResult = (result: string) => Response.json({ jsonrpc: "2.0", id: 1, result });

/** A `fetch` that answers every call with `answer`'s quote for the symbol asked. */
export function diaFetch(answer: (symbol: RateSymbol) => SignedQuote = (s) => testQuote(s)) {
  return async (_url: string | URL | Request, init?: RequestInit) =>
    rpcResult(encodeAnswer(answer(askedSymbol(init))));
}
