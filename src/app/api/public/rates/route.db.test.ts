import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_RATE_PUBKEY, askedSymbol, diaFetch } from "@/test/dia-oracle";

let db: typeof import("@/db").db;
let GET: typeof import("@/app/api/public/rates/route").GET;
const fetchMock = vi.fn<typeof fetch>();

const request = (ip: string) =>
  new Request("http://localhost/api/public/rates", { headers: { "x-real-ip": ip } });

beforeAll(async () => {
  ({ db } = await import("@/db"));
});

beforeEach(async () => {
  // A new instance each time: the module remembers a failed read for a moment.
  vi.resetModules();
  ({ GET } = await import("@/app/api/public/rates/route"));
  await db.oracleQuote.deleteMany();
  vi.stubEnv("NEXT_PUBLIC_TEST_RATE_SIGNER", TEST_RATE_PUBKEY);
  // Priced payments that already exist need the rate with the feature switched off.
  vi.stubEnv("NEXT_PUBLIC_FIAT_PRICING_ENABLED", "");
  fetchMock.mockReset().mockImplementation(diaFetch());
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GET /api/public/rates", () => {
  it("answers the current quotes, shared by the CDN for 10 s", async () => {
    const response = await GET(request("192.0.2.30"));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=0, s-maxage=10");
    const { quotes } = await response.json();
    expect(quotes.map((q: { symbol: string }) => q.symbol)).toEqual(["BTC/USD", "EUR/USD"]);
  });

  it("answers what is usable when one symbol is not", async () => {
    fetchMock.mockImplementation(async (url, init) => {
      if (askedSymbol(init) === "EUR/USD") throw new Error("down");
      return diaFetch()(url, init);
    });

    const { quotes } = await (await GET(request("192.0.2.31"))).json();

    expect(quotes.map((q: { symbol: string }) => q.symbol)).toEqual(["BTC/USD"]);
  });

  it("never lets an empty answer be cached", async () => {
    fetchMock.mockImplementation(async () => {
      throw new Error("down");
    });

    const response = await GET(request("192.0.2.32"));

    expect(await response.json()).toEqual({ quotes: [] });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("limits each client to 120 a minute", async () => {
    for (let i = 0; i < 120; i++) expect((await GET(request("192.0.2.33"))).status).toBe(200);
    expect((await GET(request("192.0.2.33"))).status).toBe(429);
    expect((await GET(request("192.0.2.34"))).status).toBe(200);
  }, 30_000);
});
