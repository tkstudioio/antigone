// The browser tests' price oracle (e2e/oracle.ts), read with the server's own code: the only proof, short
// of a browser run, that the app can price with it and that e2e/currency.spec.ts can take it down and back.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { computeFee } from "@/lib/contract/fee";
import { satsForPart, satsForPrice, verifyRate } from "@/lib/rate/rate";
import { startOracle } from "../../e2e/oracle";

const PRICE = { currency: "EUR" as const, value: 5_000 };

let oracle: Awaited<ReturnType<typeof startOracle>>;
let rates: typeof import("@/lib/backend/rates");
let db: typeof import("@/db").db;

const control = (state: "up" | "down") => fetch(`${oracle.url}/${state}`, { method: "POST" });

beforeAll(async () => {
  oracle = await startOracle(0);
  vi.stubEnv("DIA_RPC_URL", oracle.url);
  vi.stubEnv("NEXT_PUBLIC_TEST_RATE_SIGNER", oracle.signer);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // `config` reads the URL as it is imported.
  vi.resetModules();
  rates = await import("@/lib/backend/rates");
  ({ db } = await import("@/db"));
  await db.oracleQuote.deleteMany();
});

afterAll(async () => {
  await db.oracleQuote.deleteMany();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await oracle.stop();
});

describe("the stand-in price oracle", () => {
  it("answers quotes the server verifies, at the price the browser tests count on", async () => {
    const rate = await rates.fixRate("EUR");

    const verified = verifyRate(rate, "EUR")!;
    const amount = satsForPrice(PRICE, verified);
    expect(amount).toBe(2_007);
    // The figures of the paid test's refund of €20.00, with a 1% fee on a dust of 330.
    expect(satsForPart(2_000, { price: PRICE, amount })).toBe(803);
    expect(computeFee(amount, 100, 330)).toBe(330);
  });

  it("can be taken down and brought back, once the stored quotes are gone", async () => {
    await control("down");
    await db.oracleQuote.deleteMany();
    await expect(rates.fixRate("EUR")).rejects.toThrow(rates.RateUnavailableError);

    await control("up");
    await db.oracleQuote.deleteMany();
    // The server remembers for 1.5 s that there was nothing.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await expect(rates.fixRate("EUR")).resolves.toMatchObject({ quotes: expect.any(Array) });
  });
});
