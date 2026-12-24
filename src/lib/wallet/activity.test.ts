import type { ArkTransaction } from "@arkade-os/sdk";
import { describe, expect, it } from "vitest";
import {
  classifyHistory,
  classifyTransaction,
  dayLabel,
  groupByDay,
  MAINTENANCE_MAX_SATS,
  type ActivityPayment,
  type ClassifyContext,
} from "./activity";
import type { LightningMove } from "@/lib/lightning/wallet-swaps";
import type { SendLogEntry } from "./send-log";

const tx = (
  over: Partial<Omit<ArkTransaction, "key">> & { key?: Partial<ArkTransaction["key"]> }
) =>
  ({
    type: "RECEIVED",
    amount: 1000,
    settled: true,
    createdAt: 1_000,
    ...over,
    key: { boardingTxid: "", commitmentTxid: "", arkTxid: "", ...over.key },
  }) as ArkTransaction;

const payment: ActivityPayment = {
  id: "pay_1",
  description: "Coffee",
  reference: "order-7",
  status: "released",
};

const sent = (over: Partial<SendLogEntry>): SendLogEntry => ({
  txid: "ark1",
  destination: "tark1destinationaddress",
  kind: "external",
  amount: 1000,
  createdAt: 1_000,
  ...over,
});

const ctx: ClassifyContext = {
  ownPubkey: "02aa",
  accountNames: new Map([
    ["02aa", "Me"],
    ["02bb", "Shop"],
  ]),
};

describe("classifyTransaction", () => {
  it("a received tx of a payment is a payout linking to the payment", () => {
    const a = classifyTransaction(tx({ key: { arkTxid: "ark1" } }), {
      ...ctx,
      payments: new Map([["ark1", payment]]),
    });
    expect(a).toMatchObject({
      kind: "payout",
      title: "Payment from Coffee",
      subtitle: "Paid out",
      href: "/payments/pay_1",
      directTransfer: false,
      incoming: true,
    });
  });

  it("falls back to the reference when the description is empty", () => {
    const a = classifyTransaction(tx({ key: { arkTxid: "ark1" } }), {
      payments: new Map([["ark1", { ...payment, description: " " }]]),
    });
    expect(a.title).toBe("Payment from order-7");
  });

  it("matches a payment on the commitment txid too", () => {
    const a = classifyTransaction(tx({ key: { commitmentTxid: "c1" } }), {
      payments: new Map([["c1", payment]]),
    });
    expect(a.kind).toBe("payout");
  });

  it("a sent tx of a payment is refund-sent and also links to it", () => {
    const a = classifyTransaction(tx({ type: "SENT" as never, key: { arkTxid: "ark1" } }), {
      payments: new Map([["ark1", payment]]),
    });
    expect(a).toMatchObject({ kind: "refund-sent", href: "/payments/pay_1" });
  });

  it("a send to another account of the device is self, with the account's name", () => {
    const a = classifyTransaction(tx({ type: "SENT" as never, key: { arkTxid: "ark1" } }), {
      ...ctx,
      sendLog: [sent({ kind: "self", toAccountPubkey: "02bb" })],
    });
    expect(a).toMatchObject({
      kind: "self",
      title: "To your account Shop",
      subtitle: "Between your wallets",
      counterparty: "Shop",
      counterpartyIsAccount: true,
      directTransfer: true,
    });
  });

  it("a send to the account's own address is between own addresses", () => {
    const a = classifyTransaction(tx({ type: "SENT" as never, key: { arkTxid: "ark1" } }), {
      ...ctx,
      sendLog: [sent({ kind: "self", toAccountPubkey: "02aa" })],
    });
    expect(a).toMatchObject({ kind: "self", title: "Between your own addresses" });
  });

  it("a receive logged by the sending account on this device is self", () => {
    const a = classifyTransaction(tx({ key: { arkTxid: "ark1" } }), {
      ...ctx,
      sendLog: [sent({ direction: "in", kind: "self", fromAccountPubkey: "02bb" })],
    });
    expect(a).toMatchObject({ kind: "self", title: "From your account Shop", incoming: true });
  });

  it("a recorded external send shows the shortened address and keeps the full one", () => {
    const a = classifyTransaction(tx({ type: "SENT" as never, key: { arkTxid: "ark1" } }), {
      ...ctx,
      sendLog: [sent({})],
    });
    expect(a).toMatchObject({
      kind: "external-out",
      title: "Sent to external wallet",
      subtitle: "tark1desti…ddress",
      counterparty: "tark1destinationaddress",
    });
  });

  it("an unrecorded send and an unmatched receive are external", () => {
    expect(
      classifyTransaction(tx({ type: "SENT" as never, key: { arkTxid: "x" } }), ctx)
    ).toMatchObject({ kind: "external-out", subtitle: "Destination not saved on this device" });
    expect(classifyTransaction(tx({ key: { arkTxid: "x" } }), ctx)).toMatchObject({
      kind: "external-in",
      title: "Received",
      subtitle: "From an external wallet",
    });
  });

  it("a boarding receive is a deposit, confirming until settled", () => {
    const pending = classifyTransaction(tx({ key: { boardingTxid: "b1" }, settled: false }), ctx);
    expect(pending).toMatchObject({
      kind: "deposit",
      title: "Added from the Bitcoin network",
      subtitle: "Incoming · confirming",
      pending: true,
      explorerUrl: "https://mutinynet.com/tx/b1",
    });
    expect(classifyTransaction(tx({ key: { boardingTxid: "b1" } }), ctx).pending).toBe(false);
  });

  it("a logged on-chain send is a withdrawal", () => {
    const a = classifyTransaction(
      tx({ type: "SENT" as never, key: { commitmentTxid: "c1" }, tag: "exit" }),
      { ...ctx, sendLog: [sent({ txid: "c1", kind: "onchain", destination: "tb1qaddressxyz123" })] }
    );
    expect(a).toMatchObject({
      kind: "withdrawal",
      title: "Sent to a Bitcoin address",
      counterparty: "tb1qaddressxyz123",
    });
    expect(a.subtitle).toContain("arrives after network confirmation");
  });

  it("an unlogged small batch spend is upkeep, a large one a withdrawal", () => {
    const small = classifyTransaction(
      tx({ type: "SENT" as never, key: { commitmentTxid: "c1" }, tag: "exit", amount: 120 }),
      ctx
    );
    expect(small.kind).toBe("maintenance");
    const large = classifyTransaction(
      tx({
        type: "SENT" as never,
        key: { commitmentTxid: "c2" },
        tag: "exit",
        amount: MAINTENANCE_MAX_SATS + 1,
      }),
      ctx
    );
    expect(large.kind).toBe("withdrawal");
  });

  it("a receive through a batch is a real receive, never upkeep", () => {
    const a = classifyTransaction(tx({ key: { commitmentTxid: "c1" }, tag: "batch" }), ctx);
    expect(a.kind).toBe("external-in");
  });

  it("marks unsettled transactions as pending and gives an Arkade explorer link", () => {
    const a = classifyTransaction(tx({ key: { arkTxid: "ark1" }, settled: false }), ctx);
    expect(a).toMatchObject({
      pending: true,
      explorerUrl: "https://explorer.mutinynet.arkade.sh/tx/ark1",
    });
  });
});

describe("classifyHistory and grouping", () => {
  const now = new Date(2026, 11, 19, 15, 0).getTime();
  const at = (days: number) => now - days * 24 * 60 * 60 * 1000;

  it("names the transactions of Lightning swaps", () => {
    const move = { sats: 2056, feeSats: 57, bolt11: "lntbs1invoice" };
    const lightning = new Map<string, LightningMove>([
      ["out", { ...move, role: "sent", status: "sending" }],
      ["back", { ...move, role: "returned", status: "returned" }],
      ["in", { ...move, role: "received", status: "received" }],
    ]);
    const classify = (over: Parameters<typeof tx>[0], sendLog: SendLogEntry[] = []) =>
      classifyTransaction(tx(over), { ...ctx, lightning, sendLog });

    const log = sent({ txid: "out", kind: "lightning", destination: "alice@example.com" });
    expect(classify({ type: "SENT" as never, key: { arkTxid: "out" } }, [log])).toMatchObject({
      kind: "lightning-out",
      counterparty: "alice@example.com",
      lightning: { sats: 2056, feeSats: 57 },
      pending: true,
      directTransfer: false,
    });
    expect(classify({ key: { arkTxid: "back" } }).kind).toBe("lightning-returned");
    expect(classify({ key: { arkTxid: "in" } }).kind).toBe("lightning-in");
    // Without the swap record the send log still says it was Lightning.
    const alone = sent({ txid: "gone", kind: "lightning", destination: "alice@example.com" });
    expect(classify({ type: "SENT" as never, key: { arkTxid: "gone" } }, [alone])).toMatchObject({
      kind: "lightning-out",
      pending: false,
    });
  });

  it("sorts newest first", () => {
    const list = classifyHistory(
      [tx({ createdAt: 1, key: { arkTxid: "a" } }), tx({ createdAt: 2, key: { arkTxid: "b" } })],
      ctx
    );
    expect(list.map((a) => a.id)).toEqual(["b", "a"]);
  });

  it("labels Today, Yesterday and older dates", () => {
    expect(dayLabel(now - 1000, now)).toBe("Today");
    expect(dayLabel(at(1), now)).toBe("Yesterday");
    expect(dayLabel(at(5), now)).toBe("Dec 14, 2026");
  });

  it("groups consecutive rows of one day", () => {
    const items = classifyHistory(
      [
        tx({ createdAt: now - 1000, key: { arkTxid: "a" } }),
        tx({ createdAt: now - 2000, key: { arkTxid: "b" } }),
        tx({ createdAt: at(1), key: { arkTxid: "c" } }),
      ],
      ctx
    );
    const groups = groupByDay(items, now);
    expect(groups.map((g) => [g.label, g.items.length])).toEqual([
      ["Today", 2],
      ["Yesterday", 1],
    ]);
  });
});
