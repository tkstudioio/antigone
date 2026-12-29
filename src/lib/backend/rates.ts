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
/** DIA's read and the wait for another instance's read, together. */
const READ_TIMEOUT_MS = 3_000;
/** With less than this left there is no read to try: the claim is left to someone with time. */
const MIN_READ_MS = 500;
/** A caller's whole time, a slow database included: what it has by then is the answer. */
const CALLER_TIMEOUT_MS = READ_TIMEOUT_MS + 500;
/** How long after a claim its reader may still store a quote: its timeout and the write. */
const READER_DONE_MS = READ_TIMEOUT_MS + 500;
const POLL_MS = 250;
/** How long this instance answers "none" without asking again. */
const MISS_MS = 1_500;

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

/** An answer of the RPC that holds no result. Its message is ours: theirs may repeat the URL. */
class RpcError extends Error {}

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
  const body = (await response.json()) as { result?: unknown };
  if (typeof body.result !== "string") throw new RpcError(`no result (HTTP ${response.status})`);
  return decodeQuote(symbol, body.result);
}

/** DIA's latest quote for `symbol`, or null when none usable could be read within `ms`. */
async function readDia(symbol: RateSymbol, ms: number): Promise<SignedQuote | null> {
  // Only our own words or an error's name: its message may hold the URL, and that an API key.
  const failed = (reason: string) => {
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
    if (error instanceof RpcError) return failed(error.message);
    return failed(error instanceof Error ? error.name : "unknown error");
  }
}

/** The stored quote, if it is this symbol's and signed, and the age of the last claim. */
async function load(symbol: RateSymbol) {
  const [row] = await db.$queryRaw<
    { quote: string | null; failed: boolean; claim_age_ms: number }[]
  >`
    SELECT "quote", "failed",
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
  // No row: nobody has ever claimed the symbol.
  return { quote, failed: row?.failed ?? false, claimAgeMs: row?.claim_age_ms ?? Infinity };
}

/**
 * Takes the right to read `symbol` for the next 10 s: one statement, so two instances cannot both
 * win, the first callers ever included. The database's clock, the same for all of them.
 */
async function claim(symbol: RateSymbol): Promise<boolean> {
  const rows = await db.$queryRaw<{ symbol: string }[]>`
    INSERT INTO "oracle_quote" AS q ("symbol", "claimed_at")
    VALUES (${symbol}, now() AT TIME ZONE 'utc')
    ON CONFLICT ("symbol") DO UPDATE SET "claimed_at" = EXCLUDED."claimed_at", "failed" = false
    WHERE q."claimed_at" <= (now() AT TIME ZONE 'utc')
      - ${CLAIM_INTERVAL_MS}::double precision * interval '1 millisecond'
    RETURNING "symbol"`;
  return rows.length > 0;
}

/** Records what a read brought. A database that fails here must not lose the answer. */
async function record(symbol: RateSymbol, data: { quote: string } | { failed: true }) {
  try {
    await db.oracleQuote.update({ where: { symbol }, data });
  } catch (error) {
    console.warn(
      `[rates] the ${symbol} read could not be stored:`,
      error instanceof Error ? error.name : "unknown error"
    );
  }
}

// What this instance knows of each symbol, so that a burst of requests costs the database one.
/** The read under way, which later callers join. */
const flights = new Map<RateSymbol, Promise<SignedQuote | null>>();
/** The last signed quote loaded or read. */
const seen = new Map<RateSymbol, SignedQuote>();
/** Until when (ms) a symbol that had nothing usable is not asked about again. */
const missedUntil = new Map<RateSymbol, number>();

/** A table left behind by a store that failed must not take this instance back to an older quote. */
function remember(symbol: RateSymbol, quote: SignedQuote): void {
  const known = seen.get(symbol);
  if (!known || quote.timestamp >= known.timestamp) seen.set(symbol, quote);
}

const usableAt = (quote: SignedQuote | null | undefined, atSec: number) =>
  quote && isUsable(quote, atSec) ? quote : null;

/** The stored quote, or DIA's if this instance gets to read it, or what another one brings. */
async function obtainQuote(symbol: RateSymbol, at: () => number): Promise<SignedQuote | null> {
  const deadline = Date.now() + READ_TIMEOUT_MS;
  const usable = (quote: SignedQuote | null) => usableAt(quote, at());
  const loadSeen = async () => {
    const row = await load(symbol);
    if (row.quote) remember(symbol, row.quote);
    return row;
  };

  const row = await loadSeen();
  let stored = row.quote;
  if (usable(stored) && at() - stored!.timestamp <= FRESH_SEC) return stored;

  const free = row.claimAgeMs >= CLAIM_INTERVAL_MS && deadline - Date.now() >= MIN_READ_MS;
  if (free && (await claim(symbol))) {
    // A slow claim may have used the time up: the read it bought is still tried.
    const read = await readDia(symbol, Math.max(MIN_READ_MS, deadline - Date.now()));
    if (!read) {
      // Tells the instances waiting for it to stop.
      await record(symbol, { failed: true });
      return usable(stored);
    }
    remember(symbol, read);
    await record(symbol, { quote: JSON.stringify(read) });
    return usable(read);
  }

  // The row already says that no read is coming: nothing to wait for.
  if (!free && (row.failed || row.claimAgeMs >= READER_DONE_MS)) return usable(stored);

  // Another instance has the read. With nothing usable stored, wait for what it brings.
  for (;;) {
    if (usable(stored)) return stored;
    const next = await loadSeen();
    stored = next.quote;
    if (usable(stored)) return stored;
    if (next.failed || next.claimAgeMs >= READER_DONE_MS || Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/** A quote at most 60 s old at `atSec` (default: now), or null, in about 3.5 s at the latest. */
async function currentQuote(symbol: RateSymbol, atSec?: number): Promise<SignedQuote | null> {
  const at = () => atSec ?? nowSec();
  const known = () => usableAt(seen.get(symbol), at());
  // A given second is a question of its own: nothing is shared or remembered for it.
  if (atSec !== undefined) return within(obtainQuote(symbol, at), CALLER_TIMEOUT_MS, known);

  let flight = flights.get(symbol);
  if (flight) {
    // A caller that joins never waits for a quote it already has.
    const ready = known();
    if (ready) return ready;
  } else {
    if (Date.now() < (missedUntil.get(symbol) ?? 0)) return null;
    flight = obtainQuote(symbol, at)
      .then((quote) => {
        if (!quote) missedUntil.set(symbol, Date.now() + MISS_MS);
        return quote;
      })
      .finally(() => flights.delete(symbol));
    flights.set(symbol, flight);
  }
  return within(
    flight.then((quote) => usableAt(quote, at())),
    CALLER_TIMEOUT_MS,
    known
  );
}

/**
 * One quote per symbol, each at most 60 s old at `atSec` (default: when it is answered), reading DIA
 * if needed; null unless every symbol has one. Takes about 3.5 s at most.
 */
export async function currentQuotes(
  symbols: RateSymbol[],
  atSec?: number
): Promise<SignedQuote[] | null> {
  const quotes = await Promise.all(symbols.map((symbol) => currentQuote(symbol, atSec)));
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
