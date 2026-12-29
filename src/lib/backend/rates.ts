import "server-only";

// DIA's signed prices, read from its registry and shared by every instance through `oracle_quote`, so
// the public RPC (which limits requests) is asked at most once every 10 s whatever the traffic. A
// quote is verified before it is stored and again after it is loaded: the table is not trusted.

import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";

import { db } from "@/db";
import { config } from "@/lib/config";
import type { Currency } from "@/lib/rate/money";
import { quoteSchema, verifyQuote, type RateSymbol, type SignedQuote } from "@/lib/rate/quote";
import { symbolsOf, verifyRate, type Rate } from "@/lib/rate/rate";
import { within } from "@/lib/within";

const REGISTRY = "0x5612599CF48032d7428399d5Fcb99eDcc75c06A7";

/** Seconds: a stored quote no older than this is not worth a new read. */
const FRESH_SEC = 10;
/** Seconds: the oldest quote the server uses, and how far ahead a verifier accepts one. */
const MAX_AGE_SEC = 60;
const MAX_LEAD_SEC = 30;
/** One read of a symbol at most per this, across all instances. */
const CLAIM_INTERVAL_MS = 10_000;
/** The whole call, a wait for another instance's read included. */
const READ_TIMEOUT_MS = 3_000;
/** How long after a claim its reader may still store a quote: its timeout and the write. */
const READER_DONE_MS = READ_TIMEOUT_MS + 500;
const POLL_MS = 100;

/** No quote at most 60 s old could be had for a symbol the currency needs. */
export class RateUnavailableError extends Error {
  constructor() {
    super("The exchange rate is unavailable");
    this.name = "RateUnavailableError";
  }
}

const nowSec = () => Math.floor(Date.now() / 1000);

function isUsable(quote: SignedQuote, atSec: number): boolean {
  const age = atSec - quote.timestamp;
  return (
    age <= MAX_AGE_SEC && -age <= MAX_LEAD_SEC && atSec < quote.expiry && verifyQuote(quote, atSec)
  );
}

const word = (value: number) => value.toString(16).padStart(64, "0");
const text = (value: string) => {
  const bytes = utf8ToBytes(value);
  return word(bytes.length) + bytesToHex(bytes).padEnd(64, "0");
};

/** `getLatestIntentByType("OracleUpdate", symbol)`: two offsets, then the two strings of one word. */
function callData(symbol: RateSymbol): string {
  const selector = keccak_256(utf8ToBytes("getLatestIntentByType(string,string)")).slice(0, 4);
  return `0x${bytesToHex(selector)}${word(64)}${word(128)}${text("OracleUpdate")}${text(symbol)}`;
}

/**
 * The quote in the registry's answer: one offset word, then a tuple whose words are intentType,
 * version, chainId, nonce, expiry, symbol, price, timestamp, source, signature (offsets from the
 * tuple's start for the dynamic ones) and signer. The symbol is the one asked for: the signature
 * covers it, so another symbol's quote does not verify.
 */
function decodeQuote(symbol: RateSymbol, result: string): SignedQuote {
  const tuple = hexToBytes(result.slice(2)).subarray(32);
  const uint = (at: number) => BigInt(`0x${bytesToHex(tuple.subarray(at, at + 32))}`);
  const field = (index: number) => uint(index * 32);
  const signatureAt = Number(field(9));
  // r, s and the recovery byte, which a verification against known keys does not need.
  if (uint(signatureAt) !== BigInt(65)) throw new Error("Unexpected signature length");
  return quoteSchema.parse({
    symbol,
    price: String(field(6)),
    timestamp: Number(field(7)),
    nonce: String(field(3)),
    expiry: Number(field(4)),
    signature: bytesToHex(tuple.subarray(signatureAt + 32, signatureAt + 96)),
  });
}

async function requestQuote(symbol: RateSymbol, signal: AbortSignal): Promise<SignedQuote> {
  const response = await fetch(config.diaRpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_call",
      params: [{ to: REGISTRY, data: callData(symbol) }, "latest"],
    }),
    cache: "no-store",
    signal,
  });
  const body = (await response.json()) as { result?: unknown; error?: { message?: unknown } };
  if (typeof body.result !== "string") {
    throw new Error(`RPC ${response.status}: ${String(body.error?.message ?? "no result")}`);
  }
  return decodeQuote(symbol, body.result);
}

/** DIA's latest quote for `symbol`, or null when none usable could be read within `ms`. */
async function readDia(symbol: RateSymbol, ms: number): Promise<SignedQuote | null> {
  const failed = (reason: unknown) => {
    // Never the RPC's URL: it may carry an API key.
    console.warn(`[rates] no ${symbol} quote from DIA:`, reason);
    return null;
  };
  try {
    const quote = await within(requestQuote(symbol, AbortSignal.timeout(Math.max(0, ms))), ms, () =>
      failed("timed out")
    );
    if (!quote) return null;
    return isUsable(quote, nowSec()) ? quote : failed("unverified or stale");
  } catch (error) {
    return failed(error instanceof Error ? error.message : error);
  }
}

/** The stored quote, if it is this symbol's and signed, and the age of the last claim. */
async function load(symbol: RateSymbol) {
  const [row] = await db.$queryRaw<{ quote: string | null; claim_age_ms: number }[]>`
    SELECT "quote",
      (EXTRACT(EPOCH FROM ((now() AT TIME ZONE 'utc') - "claimed_at")) * 1000)::double precision
        AS "claim_age_ms"
    FROM "oracle_quote" WHERE "symbol" = ${symbol}`;
  let quote: SignedQuote | null = null;
  try {
    const parsed = quoteSchema.safeParse(JSON.parse(row?.quote ?? "null"));
    // Its age is the caller's to judge: here only who signed it, and for which symbol.
    if (parsed.success && parsed.data.symbol === symbol) {
      if (verifyQuote(parsed.data, parsed.data.timestamp)) quote = parsed.data;
    }
  } catch {
    // Text that is no JSON.
  }
  return { quote, claimAgeMs: row?.claim_age_ms ?? 0 };
}

/**
 * Takes the right to read `symbol` for the next 10 s: one statement, so two instances cannot both
 * win, the first callers ever included. The database's clock, the same for all of them.
 */
async function claim(symbol: RateSymbol): Promise<boolean> {
  const rows = await db.$queryRaw<{ symbol: string }[]>`
    INSERT INTO "oracle_quote" AS q ("symbol", "claimed_at")
    VALUES (${symbol}, now() AT TIME ZONE 'utc')
    ON CONFLICT ("symbol") DO UPDATE SET "claimed_at" = EXCLUDED."claimed_at"
    WHERE q."claimed_at" <= (now() AT TIME ZONE 'utc')
      - ${CLAIM_INTERVAL_MS}::double precision * interval '1 millisecond'
    RETURNING "symbol"`;
  return rows.length > 0;
}

async function currentQuote(symbol: RateSymbol, at: () => number): Promise<SignedQuote | null> {
  const deadline = Date.now() + READ_TIMEOUT_MS;
  const usable = (quote: SignedQuote | null) => (quote && isUsable(quote, at()) ? quote : null);

  let { quote: stored } = await load(symbol);
  if (usable(stored) && at() - stored!.timestamp <= FRESH_SEC) return stored;

  if (await claim(symbol)) {
    const read = await readDia(symbol, deadline - Date.now());
    if (!read) return usable(stored);
    await db.oracleQuote.update({ where: { symbol }, data: { quote: JSON.stringify(read) } });
    return usable(read);
  }

  // Another instance has the read. With nothing usable stored, wait for what it brings.
  for (;;) {
    if (usable(stored)) return stored;
    const row = await load(symbol);
    stored = row.quote;
    if (usable(stored)) return stored;
    if (row.claimAgeMs >= READER_DONE_MS || Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/**
 * One quote per symbol, each at most 60 s old at `atSec` (default: when it is answered), reading DIA
 * if needed; null unless every symbol has one. Takes about 3 s at most.
 */
export async function currentQuotes(
  symbols: RateSymbol[],
  atSec?: number
): Promise<SignedQuote[] | null> {
  const at = () => atSec ?? nowSec();
  const quotes = await Promise.all(symbols.map((symbol) => currentQuote(symbol, at)));
  return quotes.every((quote) => quote !== null) ? quotes : null;
}

/** The rate a payment in `currency` is fixed at now. Throws {@link RateUnavailableError}. */
export async function fixRate(currency: Currency): Promise<Rate> {
  const quotes = await currentQuotes(symbolsOf(currency));
  if (!quotes) throw new RateUnavailableError();
  const rate: Rate = { fixedAt: nowSec(), quotes };
  // Again at `fixedAt`: another symbol's read may have taken seconds since a quote was judged.
  if (!quotes.every((quote) => isUsable(quote, rate.fixedAt)) || !verifyRate(rate, currency)) {
    throw new RateUnavailableError();
  }
  return rate;
}
