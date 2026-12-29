// A stand-in for DIA's price registry: the JSON-RPC the app's server reads, answering quotes signed now
// with the constant test key (src/test/dia-oracle.ts). The app trusts its public half through
// `NEXT_PUBLIC_TEST_RATE_SIGNER`, which a production build ignores.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";

import type { RateSymbol } from "@/lib/rate/quote";
import { TEST_RATE_PUBKEY, askedSymbol, encodeAnswer, testQuote } from "@/test/dia-oracle";

const E18 = BigInt("1000000000000000000");

/**
 * Dollars with 18 decimals. They make a bitcoin cost €2,491,818.18, so that €50.00 is 2,007 sats: what a
 * test that pays spends, and not a figure the pay page's rounded estimate (2,010) happens to show too.
 */
export const ORACLE_PRICES: Record<RateSymbol, bigint> = {
  "BTC/USD": BigInt(2_741_000) * E18,
  "EUR/USD": (BigInt(11) * E18) / BigInt(10),
};

const now = () => Math.floor(Date.now() / 1000);

/**
 * Starts it on `port` (0: a free one). `POST /down` makes every call fail until `POST /up`: for the
 * whole app, so only one file of the tests may depend on the rate or stop it (e2e/currency.spec.ts);
 * another may show an estimate.
 */
export async function startOracle(port: number) {
  let down = false;
  const server = createServer(async (request, response) => {
    if (request.url === "/down" || request.url === "/up") {
      down = request.url === "/down";
      response.writeHead(204).end();
      return;
    }
    const body = await text(request).catch(() => null);
    if (body === null) return;
    let answer: { result: string } | { error: { code: number; message: string } };
    try {
      if (down) throw new Error("The stand-in oracle is down");
      const symbol = askedSymbol({ body });
      const timestamp = now();
      const quote = testQuote(symbol, timestamp, timestamp + 3600, ORACLE_PRICES[symbol]);
      answer = { result: encodeAnswer(quote) };
    } catch (error) {
      answer = { error: { code: -32_000, message: (error as Error).message } };
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ jsonrpc: "2.0", id: 1, ...answer }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, resolve);
  });
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    signer: TEST_RATE_PUBKEY,
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
