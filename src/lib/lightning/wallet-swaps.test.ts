import type { CorridorSwapRecord } from "@arkade-os/swap";
import { describe, expect, it } from "vitest";

import { invoicePaymentHash } from "./guards";
import { lightningMoves, openSwaps, paymentConflict, toWalletSwap } from "./wallet-swaps";

// A real mutinynet invoice of 2,056 sats (spike).
const BOLT11 =
  "lntbs20560n1p4jnfy3pp58glmlqlfzt6fv5gmyndkr78vgqsp9h3yq8p2vltquhr54c26zqwsdqqcqzzqxqrpc8sp5mvt08d0ltalx6l0l60q7x6gf54hhfnnsyyezrcsk8aawdkue7ufq9qxpqysgqsax78zwylhjxrqmgx6j5t3tphe24gtxwtuvvlz9ynn6k6fu3vvzxmq5rlhmsjelug6h8upvlggqdaxhkg9trn7xstxcck06htp8lcvgqp9x34u";
const HASH = invoicePaymentHash(BOLT11)!;
const NOW = 10_000;

type Over = Partial<Record<keyof CorridorSwapRecord, unknown>>;

const send = (over: Over = {}) =>
  ({
    id: "s1",
    family: "rfq",
    kind: "lightning_send",
    state: "pending",
    route: { take: { instrument: { kind: "invoice", bolt11: BOLT11, paymentHash: HASH } } },
    give: { amount: "2113" },
    take: { amount: "2056" },
    fee: { amount: "57" },
    lock: { hash: HASH },
    fundingTxid: "fund",
    refundLocktime: NOW + 5_000,
    expiresAt: NOW + 100,
    createdAt: NOW - 10,
    profile: {},
    ...over,
  }) as unknown as CorridorSwapRecord;

const receive = (over: Over = {}) =>
  send({
    id: "r1",
    kind: "lightning_receive",
    route: { take: { instrument: { kind: "wallet" } } },
    artifact: { kind: "invoice", bolt11: BOLT11 },
    fundingTxid: undefined,
    ...over,
  });

const status = (...args: Parameters<typeof toWalletSwap>) => toWalletSwap(...args)?.status;

describe("toWalletSwap", () => {
  it("reads the amounts, the invoice and the client's id", () => {
    expect(toWalletSwap(send(), NOW)).toMatchObject({
      id: "rfq:s1",
      direction: "send",
      status: "sending",
      bolt11: BOLT11,
      paymentHash: HASH,
      sats: 2056,
      feeSats: 57,
      giveSats: 2113,
      fundingTxid: "fund",
      refundAtSec: NOW + 5_000,
    });
    expect(toWalletSwap(send({ kind: "onchain_send" }), NOW)).toBeNull();
  });

  it("follows a send", () => {
    expect(status(send({ state: "settled" }), NOW)).toBe("paid");
    expect(status(send({ state: "refunded" }), NOW)).toBe("returned");
    expect(status(send({ state: "needs_counterparty" }), NOW)).toBe("stuck");
    expect(status(send(), NOW, "refunding")).toBe("returning");
    // Funding unknown: still on its way, not unsent.
    expect(status(send({ fundingTxid: undefined }), NOW)).toBe("sending");
    const refused = { fundingTxid: undefined, fundingNotSubmitted: { reason: "send_refused" } };
    expect(status(send({ ...refused, state: "failed" }), NOW, "cancelled")).toBe("unsent");
  });

  it("a finished record wins over what the client says about it", () => {
    expect(status(send({ state: "settled" }), NOW, "funding")).toBe("paid");
    expect(status(send({ state: "refunded" }), NOW, "funding")).toBe("returned");
  });

  it("follows a receive", () => {
    expect(status(receive(), NOW)).toBe("waiting");
    expect(status(receive(), NOW + 100)).toBe("expired");
    expect(status(receive({ state: "claimable" }), NOW + 100)).toBe("arriving");
    expect(status(receive({ state: "settled" }), NOW)).toBe("received");
    expect(status(receive({ state: "needs_counterparty" }), NOW)).toBe("stuck");
  });

  it("tells a payment that went back from an invoice nobody paid", () => {
    expect(status(receive({ state: "refunded" }), NOW + 9_000)).toBe("expired");
    expect(status(receive({ state: "needs_counterparty" }), NOW + 9_000)).toBe("expired");
    expect(status(receive({ state: "refunded", lockupSpendTxids: ["x"] }), NOW + 9_000)).toBe(
      "missed"
    );
  });
});

describe("paymentConflict", () => {
  const conflict = (record: CorridorSwapRecord) =>
    paymentConflict([toWalletSwap(record, NOW)!], BOLT11);

  it("refuses an invoice that is paid or may still be", () => {
    expect(conflict(send())).toMatch(/already in progress/);
    expect(conflict(send({ fundingTxid: undefined }))).toMatch(/already in progress/);
    expect(conflict(send({ state: "settled" }))).toMatch(/already paid/);
    expect(conflict(send({ state: "failed" }))).toMatch(/already in progress/);
    // Said to be back, but no transaction shows it.
    expect(conflict(send({ state: "refunded" }))).toMatch(/already in progress/);
  });

  it("allows one that came back or never left", () => {
    expect(conflict(send({ state: "refunded", refundTxid: "back" }))).toBeNull();
    expect(
      conflict(send({ fundingTxid: undefined, fundingNotSubmitted: { reason: "send_refused" } }))
    ).toBeNull();
    expect(conflict(send({ lock: { hash: "00" } }))).toBeNull();
  });

  it("refuses this wallet's own invoice and an unreadable one", () => {
    expect(conflict(receive())).toMatch(/invoice of this wallet/);
    expect(paymentConflict([], "lnbc-nonsense")).toMatch(/cannot be read/);
  });
});

describe("lightningMoves and openSwaps", () => {
  it("names the transactions of each swap", () => {
    const moves = lightningMoves([
      toWalletSwap(send({ state: "refunded", refundTxid: "back" }), NOW)!,
      toWalletSwap(receive({ state: "settled", profile: { claimTxid: "claim" } }), NOW)!,
    ]);
    expect([...moves].map(([txid, move]) => [txid, move.role])).toEqual([
      ["fund", "sent"],
      ["back", "returned"],
      ["claim", "received"],
    ]);
  });

  it("lists what is unfinished, newest first, and a missed receive for a day", () => {
    const missed = toWalletSwap(
      receive({ id: "m", state: "refunded", lockupSpendTxids: ["x"], createdAt: NOW - 20 }),
      NOW
    )!;
    const swaps = [
      missed,
      toWalletSwap(send({ id: "done", state: "settled" }), NOW)!,
      toWalletSwap(send({ id: "live" }), NOW)!,
      toWalletSwap(receive({ id: "old", expiresAt: NOW - 1 }), NOW)!,
    ];
    expect(openSwaps(swaps, NOW).map((s) => s.id)).toEqual(["rfq:live", "rfq:m"]);
    expect(openSwaps([missed], NOW + 86_400)).toEqual([]);
  });
});
