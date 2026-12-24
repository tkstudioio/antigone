import { describe, expect, it } from "vitest";
import type { Swap } from "@arkade-os/swap";

import {
  addressAmount,
  invoiceRequestUrl,
  LightningSendError,
  lnurlPayUrl,
  maxInvoiceSats,
  parseLightningDestination,
  parsePayRequest,
  planSend,
  requestAddressInvoice,
  sendFeeEstimate,
  sendStatus,
  toSendSwap,
} from "@/lib/lightning/send";

// A real mutinynet invoice of 2,056 sats (spike), long expired.
const BOLT11 =
  "lntbs20560n1p4jnfy3pp58glmlqlfzt6fv5gmyndkr78vgqsp9h3yq8p2vltquhr54c26zqwsdqqcqzzqxqrpc8sp5mvt08d0ltalx6l0l60q7x6gf54hhfnnsyyezrcsk8aawdkue7ufq9qxpqysgqsax78zwylhjxrqmgx6j5t3tphe24gtxwtuvvlz9ynn6k6fu3vvzxmq5rlhmsjelug6h8upvlggqdaxhkg9trn7xstxcck06htp8lcvgqp9x34u";
const INVOICE = parseLightningDestination(BOLT11) as {
  kind: "invoice";
  sats: number;
  expiresAtSec: number;
};
/** A moment at which the invoice above is still valid. */
const FRESH = INVOICE.expiresAtSec - 600;

describe("parseLightningDestination", () => {
  it("reads an invoice, its amount and its expiry", () => {
    expect(INVOICE.kind).toBe("invoice");
    expect(INVOICE.sats).toBe(2056);
    expect(INVOICE.expiresAtSec).toBeGreaterThan(1_700_000_000);
  });

  it("accepts the lightning: prefix and upper case (QR payloads)", () => {
    expect(parseLightningDestination(`lightning:${BOLT11}`)).toEqual(INVOICE);
    expect(parseLightningDestination(`  LIGHTNING:${BOLT11.toUpperCase()} `)).toEqual(INVOICE);
  });

  it("reads a Lightning address", () => {
    expect(parseLightningDestination("Alice@Example.com")).toEqual({
      kind: "address",
      name: "alice",
      domain: "example.com",
    });
    expect(parseLightningDestination("lightning:a.b+c@pay.example.org")).toEqual({
      kind: "address",
      name: "a.b+c",
      domain: "pay.example.org",
    });
  });

  it("refuses everything else", () => {
    for (const text of ["", "tark1qq", "alice@localhost", "a@b@c.com", "lnbc1garbage", "hello"]) {
      expect(parseLightningDestination(text)).toBeNull();
    }
  });
});

describe("amount math", () => {
  it("estimates the fee as the solver quoted it (spike: wallet gives -> fee)", () => {
    expect(sendFeeEstimate(433)).toBe(52);
    expect(sendFeeEstimate(1107)).toBe(54);
    expect(sendFeeEstimate(2113)).toBe(57);
    expect(sendFeeEstimate(10_157)).toBe(81);
    expect(sendFeeEstimate(100_653)).toBe(352);
  });

  it("suggests an invoice whose estimated cost never exceeds the balance", () => {
    expect(maxInvoiceSats(433)).toBe(381);
    expect(maxInvoiceSats(10_157)).toBe(10_076);
    expect(maxInvoiceSats(100_653)).toBe(100_301);
    for (const balance of [382, 500, 999, 12_345, 333_333, 4_000_000]) {
      const invoice = maxInvoiceSats(balance)!;
      expect(invoice + sendFeeEstimate(balance)).toBeLessThanOrEqual(balance);
      // No more than a sat or two is left behind.
      expect(balance - invoice - sendFeeEstimate(invoice + sendFeeEstimate(invoice))).toBeLessThan(
        3
      );
    }
  });

  it("has nothing to suggest below the smallest invoice, and caps at the largest", () => {
    expect(maxInvoiceSats(0)).toBeNull();
    expect(maxInvoiceSats(381)).toBeNull();
    expect(maxInvoiceSats(382)).toBe(330);
    expect(maxInvoiceSats(9_000_000)).toBe(5_000_000);
    expect(maxInvoiceSats(Number.NaN)).toBeNull();
  });
});

describe("LNURL-pay", () => {
  const address = { name: "alice", domain: "example.com" };
  const payRequest = {
    tag: "payRequest",
    callback: "https://example.com/lnurlp/alice/callback?x=1",
    minSendable: 1000,
    maxSendable: 100_000_000,
    metadata: "[]",
  };

  it("builds the well-known URL and the callback with millisats", () => {
    expect(lnurlPayUrl(address)).toBe("https://example.com/.well-known/lnurlp/alice");
    expect(invoiceRequestUrl(payRequest.callback, 2056)).toBe(
      "https://example.com/lnurlp/alice/callback?x=1&amount=2056000"
    );
  });

  it("reads the limits in whole sats", () => {
    expect(parsePayRequest({ ...payRequest, minSendable: 1500, maxSendable: 9999 })).toEqual({
      callback: payRequest.callback,
      minSats: 2,
      maxSats: 9,
    });
  });

  it("refuses an error, another tag and a callback that is not https", () => {
    expect(() => parsePayRequest({ status: "ERROR", reason: "no such user" })).toThrow(
      /no such user/
    );
    expect(() => parsePayRequest({ ...payRequest, tag: "withdrawRequest" })).toThrow(
      LightningSendError
    );
    expect(() => parsePayRequest({ ...payRequest, callback: "http://example.com/cb" })).toThrow(
      LightningSendError
    );
    expect(() => parsePayRequest(null)).toThrow(LightningSendError);
  });

  it("asks for everything the wallet can send, within the address limits", () => {
    expect(addressAmount(10_157, { minSats: 1, maxSats: 100_000 })).toBe(10_076);
    expect(addressAmount(10_157, { minSats: 1, maxSats: 5000 })).toBe(5000);
    expect(() => addressAmount(10_157, { minSats: 20_000, maxSats: 100_000 })).toThrow(
      LightningSendError
    );
    expect(() => addressAmount(300, { minSats: 1, maxSats: 100_000 })).toThrow(/too small/);
  });

  const respond = (body: unknown, ok = true) =>
    (async () => ({
      ok,
      status: ok ? 200 : 500,
      json: async () => body,
    })) as unknown as typeof fetch;

  it("accepts only an invoice of exactly the amount asked", async () => {
    const fetchImpl = respond({ pr: BOLT11.toUpperCase(), routes: [] });
    expect(await requestAddressInvoice(address, payRequest.callback, 2056, fetchImpl)).toBe(BOLT11);
    await expect(
      requestAddressInvoice(address, payRequest.callback, 2000, fetchImpl)
    ).rejects.toThrow(/another amount/);
    await expect(
      requestAddressInvoice(address, payRequest.callback, 2056, respond({ pr: 5 }))
    ).rejects.toThrow(LightningSendError);
  });

  it("says so when the domain cannot be reached or answers an error", async () => {
    const blocked = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    await expect(
      requestAddressInvoice(address, payRequest.callback, 2056, blocked)
    ).rejects.toThrow(/cannot be reached.*paste it instead/);
    await expect(
      requestAddressInvoice(address, payRequest.callback, 2056, respond({}, false))
    ).rejects.toThrow(/HTTP 500/);
    await expect(
      requestAddressInvoice(
        address,
        payRequest.callback,
        2056,
        respond({ status: "ERROR", reason: "amount too low" })
      )
    ).rejects.toThrow(/amount too low/);
  });
});

describe("planSend", () => {
  const priced = (feeSats: number) => async (bolt11: string) => {
    const sats = (parseLightningDestination(bolt11) as { sats: number }).sats;
    return { sats, feeSats, giveSats: sats + feeSats, tag: "quote" };
  };

  it("prices a pasted invoice and says what stays in the wallet", async () => {
    const plan = await planSend({ text: BOLT11, balance: 3000, nowSec: FRESH, price: priced(57) });
    expect(plan).toEqual({
      bolt11: BOLT11,
      address: null,
      sats: 2056,
      feeSats: 57,
      giveSats: 2113,
      leftover: 887,
      tag: "quote",
    });
    expect(
      (await planSend({ text: BOLT11, balance: 2113, nowSec: FRESH, price: priced(57) })).leftover
    ).toBe(0);
  });

  it("refuses an invoice the wallet cannot afford, with the amount that fits", async () => {
    // 2,112 sats: one short of invoice + fee.
    await expect(
      planSend({ text: BOLT11, balance: 2112, nowSec: FRESH, price: priced(57) })
    ).rejects.toThrow(/costs 2,113 sats.*holds 2,112 sats.*2,055 sats or less/);
    // Below the invoice itself: refused before any quote.
    const never = async () => {
      throw new Error("quoted");
    };
    await expect(
      planSend({ text: BOLT11, balance: 2000, nowSec: FRESH, price: never })
    ).rejects.toThrow(/is for 2,056 sats and the wallet holds 2,000 sats/);
  });

  it("refuses an expired invoice and unusable text before any quote", async () => {
    const never = async () => {
      throw new Error("quoted");
    };
    await expect(
      planSend({ text: BOLT11, balance: 9000, nowSec: INVOICE.expiresAtSec, price: never })
    ).rejects.toThrow(/expired/);
    await expect(
      planSend({ text: "tark1qq", balance: 9000, nowSec: FRESH, price: never })
    ).rejects.toThrow(/Lightning invoice or a Lightning address/);
  });

  /** A Lightning address that mints an invoice of the fixture's 2,056 sats whatever is asked. */
  function addressFetch(asked: number[]) {
    return (async (url: string) => {
      const amount = new URL(url).searchParams.get("amount");
      if (amount !== null) asked.push(Number(amount) / 1000);
      return {
        ok: true,
        status: 200,
        json: async () =>
          amount === null
            ? {
                tag: "payRequest",
                callback: "https://example.com/cb",
                minSendable: 1000,
                maxSendable: 1e11,
              }
            : { pr: BOLT11 },
      };
    }) as unknown as typeof fetch;
  }

  it("asks a Lightning address for the amount given, never for another one", async () => {
    const asked: number[] = [];
    const base = {
      text: "alice@example.com",
      nowSec: FRESH,
      price: priced(57),
      fetchImpl: addressFetch(asked),
    };
    expect(await planSend({ ...base, sats: 2056, balance: 5000 })).toMatchObject({
      sats: 2056,
      giveSats: 2113,
      leftover: 2887,
    });
    // One sat short of the fee: refused, not lowered.
    await expect(planSend({ ...base, sats: 2056, balance: 2112 })).rejects.toThrow(
      /costs 2,113 sats.*up to 2,055 sats/
    );
    expect(asked).toEqual([2056, 2056]);
    // Below the smallest swap: refused before asking for an invoice.
    await expect(planSend({ ...base, sats: 100, balance: 5000 })).rejects.toThrow(
      /can receive 330 sats to/
    );
    expect(asked).toHaveLength(2);
  });

  it("asks a Lightning address for everything the wallet can send", async () => {
    const asked: number[] = [];
    // maxInvoiceSats(2113) = 2056: the fixture's amount.
    const plan = await planSend({
      text: "alice@example.com",
      balance: 2113,
      nowSec: FRESH,
      price: priced(57),
      fetchImpl: addressFetch(asked),
    });
    expect(asked).toEqual([2056]);
    expect(plan).toMatchObject({
      address: "alice@example.com",
      bolt11: BOLT11,
      sats: 2056,
      giveSats: 2113,
      leftover: 0,
    });
  });

  it("asks once more for less when the real fee is above the estimate", async () => {
    const asked: number[] = [];
    await expect(
      planSend({
        text: "alice@example.com",
        balance: 2113,
        nowSec: FRESH,
        // 3 sats above the estimate: the retry asks for 2,053, the fake still returns 2,056.
        price: priced(60),
        fetchImpl: addressFetch(asked),
      })
    ).rejects.toThrow(/another amount/);
    expect(asked).toEqual([2056, 2053]);
  });
});

describe("send swaps", () => {
  const swap = (extra: object = {}) =>
    ({
      id: "rfq:1",
      outcome: "funded",
      route: { give: { corridor: "arkade" }, take: { corridor: "lightning" } },
      give: { amount: BigInt(2113) },
      take: { amount: BigInt(2056) },
      fee: { amount: BigInt(57) },
      refundLocktime: 1_800_000_000,
      createdAt: 1_799_990_000,
      ...extra,
    }) as unknown as Swap;

  it("maps a send and ignores a receive of the same key", () => {
    expect(toSendSwap(swap())).toEqual({
      id: "rfq:1",
      outcome: "funded",
      sats: 2056,
      giveSats: 2113,
      feeSats: 57,
      refundAtSec: 1_800_000_000,
      createdAtSec: 1_799_990_000,
      failure: null,
    });
    expect(
      toSendSwap(swap({ route: { give: { corridor: "lightning" }, take: { corridor: "arkade" } } }))
    ).toBeNull();
    expect(toSendSwap(swap({ outcome: "needs_recovery", blockedReason: "why" }))?.failure).toBe(
      "why"
    );
  });

  it("names where a send stands", () => {
    expect(["accepted", "funding", "funded", "open"].map(sendStatus)).toEqual(
      Array(4).fill("sending")
    );
    expect(sendStatus("paid")).toBe("paid");
    expect(sendStatus("refunding")).toBe("returning");
    expect(sendStatus("refunded")).toBe("returned");
    expect(["failed", "needs_recovery"].map(sendStatus)).toEqual(["stuck", "stuck"]);
  });
});
