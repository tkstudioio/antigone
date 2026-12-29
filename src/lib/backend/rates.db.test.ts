import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyRate } from "@/lib/rate/rate";
import type { RateSymbol, SignedQuote } from "@/lib/rate/quote";
import { TEST_RATE_PUBKEY, diaFetch, encodeAnswer, rpcResult, testQuote } from "@/test/dia-oracle";

let db: typeof import("@/db").db;
let rates: typeof import("@/lib/backend/rates");

const BOTH: RateSymbol[] = ["BTC/USD", "EUR/USD"];
const now = () => Math.floor(Date.now() / 1000);
const fetchMock = vi.fn<typeof fetch>();
const down = async () => {
  throw new Error("DIA is down");
};

/** A row as an earlier read left it, `claimed` seconds ago. */
async function seed(symbol: RateSymbol, quote: SignedQuote | string | null, claimed = 30) {
  const data = {
    quote: quote === null || typeof quote === "string" ? quote : JSON.stringify(quote),
    claimedAt: new Date(Date.now() - claimed * 1000),
  };
  await db.oracleQuote.upsert({ where: { symbol }, create: { symbol, ...data }, update: data });
}
const storedQuote = async (symbol: RateSymbol) =>
  (await db.oracleQuote.findUnique({ where: { symbol } }))?.quote ?? null;
async function timed<T>(work: Promise<T>) {
  const start = Date.now();
  const value = await work;
  return { value, ms: Date.now() - start };
}

/** A server instance of its own: the module keeps state in memory. */
async function instance() {
  vi.resetModules();
  return import("@/lib/backend/rates");
}
/** The queries of the last instance made, which has its own client. */
async function queriesOfLastInstance() {
  const { db } = await import("@/db");
  return vi.spyOn(db, "$queryRaw");
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const slowly =
  (ms: number, answer: typeof fetch) =>
  async (...args: Parameters<typeof fetch>) => {
    await sleep(ms);
    return answer(...args);
  };

beforeAll(async () => {
  ({ db } = await import("@/db"));
});

beforeEach(async () => {
  rates = await instance();
  await db.oracleQuote.deleteMany();
  vi.stubEnv("NEXT_PUBLIC_TEST_RATE_SIGNER", TEST_RATE_PUBKEY);
  fetchMock.mockReset().mockImplementation(diaFetch());
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("currentQuotes", () => {
  it("asks DIA's registry for each symbol and stores the answer", async () => {
    const quotes = await rates.currentQuotes(BOTH);

    expect(quotes?.map((q) => q.symbol)).toEqual(BOTH);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://rpc.diadata.org/");
    expect(init?.method).toBe("POST");
    const call = JSON.parse(String(init?.body));
    expect(call.method).toBe("eth_call");
    expect(call.params[0].to.toLowerCase()).toBe("0x5612599cf48032d7428399d5fcb99edcc75c06a7");
    const selector = keccak_256(utf8ToBytes("getLatestIntentByType(string,string)")).slice(0, 4);
    expect(call.params[0].data.startsWith(`0x${bytesToHex(selector)}`)).toBe(true);
    expect(call.params[0].data).toContain(bytesToHex(utf8ToBytes("OracleUpdate")));
    expect(JSON.parse((await storedQuote("EUR/USD"))!)).toEqual(quotes![1]);
  });

  it("makes one read per symbol for two concurrent first callers", async () => {
    const other = await instance();

    const [first, second] = await Promise.all([
      rates.currentQuotes(BOTH),
      other.currentQuotes(BOTH),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(first).toHaveLength(2);
    expect(second).toEqual(first);
  });

  it("does not read while the stored quote is under 10 s old, even with no recent claim", async () => {
    const quote = testQuote("BTC/USD", now() - 8);
    await seed("BTC/USD", quote);

    expect(await rates.currentQuotes(["BTC/USD"])).toEqual([quote]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads again once the stored quote is older than 10 s", async () => {
    await seed("BTC/USD", testQuote("BTC/USD", now() - 30));

    const quotes = await rates.currentQuotes(["BTC/USD"]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(quotes![0].timestamp).toBeGreaterThanOrEqual(now() - 1);
  });

  it("reads again when the stored quote is further ahead than a verifier accepts", async () => {
    await seed("BTC/USD", testQuote("BTC/USD", now() + 60));

    const quotes = await rates.currentQuotes(["BTC/USD"]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(quotes![0].timestamp).toBeLessThanOrEqual(now());
  });

  it("answers a stored 30 s old quote when DIA fails, and reads no more for 10 s", async () => {
    const quote = testQuote("BTC/USD", now() - 30);
    await seed("BTC/USD", quote);
    fetchMock.mockImplementation(down);

    expect(await rates.currentQuotes(["BTC/USD"])).toEqual([quote]);
    expect(await rates.currentQuotes(["BTC/USD"])).toEqual([quote]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await seed("BTC/USD", quote, 11);
    await rates.currentQuotes(["BTC/USD"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("answers null when DIA fails and the stored quote is 61 s old", async () => {
    await seed("BTC/USD", testQuote("BTC/USD", now() - 61));
    fetchMock.mockImplementation(down);

    expect(await rates.currentQuotes(["BTC/USD"])).toBeNull();
    await expect(rates.fixRate("USD")).rejects.toThrow(rates.RateUnavailableError);
  });

  it("answers null when one symbol of several has no usable quote", async () => {
    fetchMock.mockImplementation(
      diaFetch((s) => testQuote(s, s === "EUR/USD" ? now() - 90 : now()))
    );

    expect(await rates.currentQuotes(BOTH)).toBeNull();
  });

  it("judges a quote at the second given: 60 s old at most, 30 s ahead at most, unexpired", async () => {
    const quote = testQuote("BTC/USD", 10_000, 10_040);
    await seed("BTC/USD", quote, 5);
    fetchMock.mockImplementation(down);

    expect(await rates.currentQuotes(["BTC/USD"], 9_970)).toEqual([quote]);
    expect(await rates.currentQuotes(["BTC/USD"], 9_969)).toBeNull();
    expect(await rates.currentQuotes(["BTC/USD"], 10_039)).toEqual([quote]);
    expect(await rates.currentQuotes(["BTC/USD"], 10_040)).toBeNull();

    const long = testQuote("BTC/USD", 10_000);
    await seed("BTC/USD", long, 5);
    expect(await rates.currentQuotes(["BTC/USD"], 10_060)).toEqual([long]);
    expect(await rates.currentQuotes(["BTC/USD"], 10_061)).toBeNull();
  });

  it.each<[string, (s: RateSymbol) => Response]>([
    ["a badly signed quote", (s) => rpcResult(encodeAnswer({ ...testQuote(s), price: "1" }))],
    ["another symbol's quote", () => rpcResult(encodeAnswer(testQuote("EUR/USD")))],
    ["a quote 61 s old", (s) => rpcResult(encodeAnswer(testQuote(s, now() - 61)))],
    ["a quote from the future", (s) => rpcResult(encodeAnswer(testQuote(s, now() + 40)))],
    ["an expired quote", (s) => rpcResult(encodeAnswer(testQuote(s, now() - 5, now() - 1)))],
    ["an RPC error", () => Response.json({ error: { message: "Rate Limit Exceeded" } })],
    ["no JSON", () => new Response("<html>", { status: 502 })],
    ["a cut answer", () => rpcResult("0x0000")],
  ])("never stores %s", async (_name, answer) => {
    fetchMock.mockImplementation(async () => answer("BTC/USD"));

    expect(await rates.currentQuotes(["BTC/USD"])).toBeNull();
    expect(await storedQuote("BTC/USD")).toBeNull();
  });

  it.each<[string, () => string]>([
    ["an altered price", () => JSON.stringify({ ...testQuote("BTC/USD"), price: "1" })],
    ["another symbol's quote", () => JSON.stringify(testQuote("EUR/USD"))],
    ["no JSON", () => "{"],
  ])("does not use a row holding %s, and replaces it", async (_name, row) => {
    await seed("BTC/USD", row(), 5);
    fetchMock.mockImplementation(down);
    expect(await rates.currentQuotes(["BTC/USD"])).toBeNull();

    await seed("BTC/USD", row(), 30);
    fetchMock.mockImplementation(diaFetch());
    const quotes = await (await instance()).currentQuotes(["BTC/USD"]);
    expect(quotes![0].symbol).toBe("BTC/USD");
    expect(await storedQuote("BTC/USD")).toBe(JSON.stringify(quotes![0]));
  });

  it("gives up on a hung RPC within 3 s, and a waiting instance with it", async () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    const other = await instance();

    const { value, ms } = await timed(
      Promise.all([rates.currentQuotes(["BTC/USD"]), other.currentQuotes(["BTC/USD"])])
    );

    expect(value).toEqual([null, null]);
    expect(ms).toBeLessThan(3_800);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  }, 10_000);

  it("waits for the instance that is reading when nothing stored is usable", async () => {
    await seed("BTC/USD", testQuote("BTC/USD", now() - 90));
    fetchMock.mockImplementation(slowly(400, diaFetch()));
    const other = await instance();

    const [first, second] = await Promise.all([
      rates.currentQuotes(["BTC/USD"]),
      other.currentQuotes(["BTC/USD"]),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first).toHaveLength(1);
    expect(second).toEqual(first);
  });

  it("does not make a caller with a usable stored quote wait for the reader", async () => {
    const quote = testQuote("BTC/USD", now() - 30);
    await seed("BTC/USD", quote, 0);

    const { value, ms } = await timed(rates.currentQuotes(["BTC/USD"]));

    expect(value).toEqual([quote]);
    expect(ms).toBeLessThan(1_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops waiting as soon as the instance that is reading has failed", async () => {
    fetchMock.mockImplementation(slowly(400, down));
    const other = await instance();

    const winner = rates.currentQuotes(["BTC/USD"]);
    await sleep(150);
    const { value, ms } = await timed(other.currentQuotes(["BTC/USD"]));

    expect(value).toBeNull();
    expect(await winner).toBeNull();
    expect(ms).toBeLessThan(1_500);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("serves a burst of callers in one instance with one read and a few queries", async () => {
    fetchMock.mockImplementation(slowly(400, down));
    const queries = await queriesOfLastInstance();
    const burst = () =>
      Promise.all(Array.from({ length: 20 }, () => rates.currentQuotes(["BTC/USD"])));

    expect(await burst()).toEqual(Array(20).fill(null));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The load and the claim: the mark that the read failed is no raw query.
    expect(queries.mock.calls.length).toBeLessThanOrEqual(2);

    // The failure is remembered for a moment: no database work at all.
    queries.mockClear();
    await burst();
    expect(queries).not.toHaveBeenCalled();

    await sleep(1_600);
    await burst();
    expect(queries).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not make a later caller of the same instance wait when a quote is usable", async () => {
    const quote = testQuote("BTC/USD", now() - 30);
    await seed("BTC/USD", quote);
    fetchMock.mockImplementation(slowly(1_500, down));

    const winner = rates.currentQuotes(["BTC/USD"]);
    await sleep(200);
    const { value, ms } = await timed(rates.currentQuotes(["BTC/USD"]));

    expect(value).toEqual([quote]);
    expect(ms).toBeLessThan(500);
    expect(await winner).toEqual([quote]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("answers a good read even when it cannot be stored", async () => {
    await db.$executeRawUnsafe(`CREATE FUNCTION refuse_quote() RETURNS trigger AS
      'BEGIN RAISE EXCEPTION ''no''; END' LANGUAGE plpgsql`);
    await db.$executeRawUnsafe(`CREATE TRIGGER refuse_quote BEFORE UPDATE OF quote ON oracle_quote
      FOR EACH ROW EXECUTE FUNCTION refuse_quote()`);
    try {
      const quotes = await rates.currentQuotes(["BTC/USD"]);

      expect(quotes).toHaveLength(1);
      expect(await storedQuote("BTC/USD")).toBeNull();
    } finally {
      await db.$executeRawUnsafe("DROP TRIGGER refuse_quote ON oracle_quote");
      await db.$executeRawUnsafe("DROP FUNCTION refuse_quote");
    }
  });

  it.each<[string, typeof fetch]>([
    [
      "a URL it cannot parse",
      async () => {
        throw new TypeError("Failed to parse URL from https://user:s3cret@rpc.example/");
      },
    ],
    [
      "an RPC error",
      async () => Response.json({ error: { message: "bad key https://rpc.example/s3cret" } }),
    ],
    ["a body that is no JSON", async () => new Response("s3cret")],
  ])("never logs the RPC's URL or words for %s", async (_name, answer) => {
    fetchMock.mockImplementation(answer);

    await rates.currentQuotes(["BTC/USD"]);

    const logged = vi.mocked(console.warn).mock.calls.flat().map(String).join(" ");
    expect(logged).toContain("BTC/USD");
    expect(logged).not.toContain("s3cret");
  });

  it("does not take the read when no time is left for it", async () => {
    await seed("BTC/USD", null, 30);
    const claimedAt = (await db.oracleQuote.findUnique({ where: { symbol: "BTC/USD" } }))!
      .claimedAt;
    const queries = await queriesOfLastInstance();
    const { db: theirs } = await import("@/db");
    const query = theirs.$queryRaw.bind(theirs);
    queries.mockRestore();
    vi.spyOn(theirs, "$queryRaw").mockImplementationOnce((async (...args: never[]) => {
      await sleep(3_100);
      return (query as (...a: never[]) => unknown)(...args);
    }) as never);

    expect(await rates.currentQuotes(["BTC/USD"])).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    const after = await db.oracleQuote.findUnique({ where: { symbol: "BTC/USD" } });
    expect(after!.claimedAt).toEqual(claimedAt);
  }, 10_000);

  it("still reads DIA when the claim was slow and left it no time", async () => {
    const { db: theirs } = await import("@/db");
    const query = theirs.$queryRaw.bind(theirs) as (...a: never[]) => Promise<unknown>;
    const spy = vi.spyOn(theirs, "$queryRaw");
    // The load answers at once; the claim is taken, and its answer is 2.9 s late.
    spy.mockImplementationOnce(query as never).mockImplementationOnce((async (...args: never[]) => {
      const rows = await query(...args);
      await sleep(2_900);
      return rows;
    }) as never);
    fetchMock.mockImplementation(slowly(250, diaFetch()));

    expect(await rates.currentQuotes(["BTC/USD"])).toHaveLength(1);
  }, 10_000);

  it("never replaces a quote it knows with an older one the table still holds", async () => {
    const old = testQuote("BTC/USD", now() - 30);
    await seed("BTC/USD", old);
    await db.$executeRawUnsafe(`CREATE FUNCTION refuse_quote() RETURNS trigger AS
      'BEGIN RAISE EXCEPTION ''no''; END' LANGUAGE plpgsql`);
    await db.$executeRawUnsafe(`CREATE TRIGGER refuse_quote BEFORE UPDATE OF quote ON oracle_quote
      FOR EACH ROW EXECUTE FUNCTION refuse_quote()`);
    try {
      const [read] = (await rates.currentQuotes(["BTC/USD"]))!;
      expect(read.timestamp).toBeGreaterThan(old.timestamp);
      // The store failed, so the next caller loads the old one.
      expect(await rates.currentQuotes(["BTC/USD"])).toEqual([old]);

      // With the database silent, what this instance knows is the answer.
      const { db: theirs } = await import("@/db");
      vi.spyOn(theirs, "$queryRaw").mockReturnValue(new Promise(() => {}) as never);
      expect(await rates.currentQuotes(["BTC/USD"])).toEqual([read]);
    } finally {
      await db.$executeRawUnsafe("DROP TRIGGER refuse_quote ON oracle_quote");
      await db.$executeRawUnsafe("DROP FUNCTION refuse_quote");
    }
  }, 10_000);

  it("ends a caller within its bound when the database does not answer", async () => {
    const { db: theirs } = await import("@/db");
    vi.spyOn(theirs, "$queryRaw").mockReturnValue(new Promise(() => {}) as never);

    const { value, ms } = await timed(rates.currentQuotes(["BTC/USD"]));

    expect(value).toBeNull();
    expect(ms).toBeLessThan(4_000);
  }, 10_000);

  it("does not wait for a reader whose time is up", async () => {
    await seed("BTC/USD", null, 5);

    const { value, ms } = await timed(rates.currentQuotes(["BTC/USD"]));

    expect(value).toBeNull();
    expect(ms).toBeLessThan(1_000);
  });
});

describe("fixRate", () => {
  it.each(["USD", "EUR"] as const)("fixes a %s rate that verifies", async (currency) => {
    const before = now();
    const rate = await rates.fixRate(currency);

    expect(rate.fixedAt).toBeGreaterThanOrEqual(before);
    expect(rate.fixedAt).toBeLessThanOrEqual(now());
    expect(rate.quotes).toHaveLength(currency === "EUR" ? 2 : 1);
    expect(verifyRate(rate, currency)).not.toBeNull();
  });
});
