import { describe, expect, it } from "vitest";
import type { Activity } from "./activity";
import { axisMax, balanceAt, balanceHistory } from "./balance-history";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_000 * DAY;

const move = (daysAgo: number, sats: number, over: Partial<Activity> = {}): Activity => ({
  id: `${daysAgo}:${sats}`,
  kind: sats > 0 ? "external-in" : "external-out",
  title: "",
  subtitle: "",
  incoming: sats > 0,
  amount: Math.abs(sats),
  pending: false,
  createdAt: NOW - daysAgo * DAY,
  explorerUrl: null,
  directTransfer: true,
  ...over,
});

describe("balanceHistory", () => {
  const history = [move(1, -200), move(10, 500), move(40, 1000)];

  it("walks back from the current balance to zero", () => {
    expect(balanceHistory(history, 1300, "all", NOW)).toEqual([
      { at: NOW - 40 * DAY, balance: 0 },
      { at: NOW - 40 * DAY, balance: 1000 },
      { at: NOW - 10 * DAY, balance: 1500 },
      { at: NOW - DAY, balance: 1300 },
      { at: NOW, balance: 1300 },
    ]);
  });

  it("opens a range with the balance the earlier transactions left", () => {
    expect(balanceHistory(history, 1300, "30d", NOW)[0]).toEqual({
      at: NOW - 30 * DAY,
      balance: 1000,
    });
    expect(balanceHistory(history, 1300, "7d", NOW)[0]).toEqual({
      at: NOW - 7 * DAY,
      balance: 1500,
    });
  });

  it("ignores a deposit that is not confirmed, whose date is unknown", () => {
    const deposit = move(0, 900, { kind: "deposit", pending: true, createdAt: 0 });
    expect(balanceHistory([deposit, ...history], 1300, "all", NOW)).toEqual(
      balanceHistory(history, 1300, "all", NOW)
    );
  });

  it("never goes below zero nor past now", () => {
    const points = balanceHistory([move(-1, 500)], 300, "7d", NOW);
    expect(points).toEqual([
      { at: NOW - 7 * DAY, balance: 0 },
      { at: NOW, balance: 300 },
      { at: NOW, balance: 300 },
    ]);
  });

  it("is flat without transactions", () => {
    expect(balanceHistory([], 0, "all", NOW).map((p) => p.balance)).toEqual([0, 0]);
  });
});

it("reads the balance between two points from the earlier one", () => {
  const points = balanceHistory([move(2, 700)], 700, "7d", NOW);
  expect(balanceAt(points, NOW - 3 * DAY)).toBe(0);
  expect(balanceAt(points, NOW - DAY)).toBe(700);
});

it("rounds the axis up", () => {
  expect([0, 100, 101, 1000, 2100, 60_000].map(axisMax)).toEqual([
    100, 100, 200, 1000, 2500, 100_000,
  ]);
});
