import { describe, expect, it } from "vitest";
import {
  PaymentCoinError,
  isReviewedValue,
  liveCoins,
  outpointOf,
  pickExtraCoin,
  pickPaymentCoin,
  readPaymentCoins,
  receivedState,
  type PaymentCoin,
} from "./coins";
import { PAYMENT_PARAMS } from "./fixtures";

// A = 100,000, maxRenewFee 200: funded from 99,200.
const P = PAYMENT_PARAMS;
const A = P.amount;
const S = { script: "5120" + "aa".repeat(32), disputeScript: "5120" + "bb".repeat(32) };
const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

const coin = (id: string, value: number, extra: object = {}) => ({
  txid: id.repeat(64),
  vout: 0,
  value,
  script: S.script,
  createdAt: new Date(NOW - DAY),
  expiresAt: new Date(NOW + 6 * DAY),
  ...extra,
});
type Coin = ReturnType<typeof coin>;
const open = (c: Coin): PaymentCoin<Coin> => ({ coin: c, at: "open" });
const disputed = (c: Coin): PaymentCoin<Coin> => ({ coin: c, at: "disputed" });

describe("liveCoins", () => {
  it("keeps spendable coins at the two derived scripts, oldest first", () => {
    const first = coin("a", A, { createdAt: new Date(1) });
    const second = coin("b", A, { script: S.disputeScript, createdAt: new Date(2) });
    const dead = [
      coin("1", A, { isSpent: true }),
      coin("2", A, { settledBy: "12".repeat(32) }),
      coin("3", A, { isSwept: true }),
      coin("4", A, { expiresAt: new Date(NOW) }),
      coin("5", A, { assets: [{ assetId: "x", amount: 1 }] }),
      coin("6", A, { script: "5120" + "cc".repeat(32) }),
    ];
    expect(liveCoins([second, ...dead, first], S, NOW)).toEqual([open(first), disputed(second)]);
  });

  it("asks the indexer for the derived scripts, never for the gateway's outpoint", async () => {
    let asked: unknown;
    const client = {
      indexer: {
        getVtxos: async (query: unknown) => {
          asked = query;
          return { vtxos: [] };
        },
      },
    };
    await readPaymentCoins(client as never, S);
    expect(asked).toEqual({ scripts: [S.script, S.disputeScript], spendableOnly: true });
  });
});

describe("pickPaymentCoin", () => {
  const main = coin("a", A);
  const other = coin("b", A);
  const dust = coin("c", 500);
  const pick = (coins: PaymentCoin<Coin>[], hint: string | null, at?: "open" | "disputed") =>
    pickPaymentCoin({ coins, params: P, hint, at });

  it("ignores a stale hint, a false one, and one naming dust, when one funded coin is there", () => {
    for (const hint of [null, "junk", `${"e".repeat(64)}:0`, outpointOf(dust)]) {
      expect(pick([open(dust), open(main)], hint).coin).toBe(main);
    }
  });

  it("lets the hint choose among several funded coins, and refuses without it", () => {
    const coins = [open(main), open(other)];
    expect(pick(coins, outpointOf(other)).coin).toBe(other);
    expect(() => pick(coins, outpointOf(dust))).toThrow(PaymentCoinError);
    expect(() => pick(coins, null)).toThrow(/reload/);
  });

  it("looks only in the contract asked for", () => {
    expect(pick([open(main), disputed(other)], outpointOf(main), "disputed").coin).toBe(other);
    expect(() => pick([open(main)], outpointOf(main), "disputed")).toThrow(/no funds/);
  });

  it("takes a coin that is not funded only when it is all there is and the hint names it", () => {
    expect(pick([open(dust)], outpointOf(dust)).coin).toBe(dust);
    expect(() => pick([open(dust)], null)).toThrow(/no funds/);
  });
});

describe("pickExtraCoin", () => {
  const main = coin("a", A);
  const extra = coin("b", A);
  const pick = (coins: PaymentCoin<Coin>[], mainLive: boolean) =>
    pickExtraCoin({ coins, params: P, outpoint: outpointOf(extra), mainLive });

  it("refuses the payment itself passed off as an extra", () => {
    expect(() => pick([open(extra)], true)).toThrow(/the payment itself/);
    expect(pick([open(main), open(extra)], true).coin).toBe(extra);
    expect(pick([disputed(main), open(extra)], true).coin).toBe(extra);
  });

  it("allows it alone once the payment settled, and refuses one that is gone", () => {
    expect(pick([open(extra)], false).coin).toBe(extra);
    expect(() => pick([open(main)], false)).toThrow(/no longer there/);
  });
});

describe("isReviewedValue", () => {
  it("allows only what renewals may have taken", () => {
    expect(isReviewedValue(P, A - 800, A)).toBe(true);
    expect(isReviewedValue(P, A - 801, A)).toBe(false);
    expect(isReviewedValue(P, 500, A)).toBe(false);
  });
});

describe("receivedState", () => {
  const state = (...coins: Coin[]) => receivedState(coins, S, P, NOW);

  it("is held only for the whole amount, live, open, and not about to expire", () => {
    expect(state(coin("a", A))).toBe("held");
    expect(state(coin("a", A - 1))).toBe("none");
    expect(state(coin("a", A, { expiresAt: new Date(NOW + 3_600_000) }))).toBe("none");
    expect(state(coin("a", A, { expiresAt: undefined }))).toBe("none");
    expect(state(coin("a", A, { assets: [{ assetId: "x", amount: 1 }] }))).toBe("none");
    expect(state()).toBe("none");
  });

  it("is settled once spent with nothing left, never when it went to dispute or was swept", () => {
    const spent = coin("a", A, { isSpent: true });
    expect(state(spent)).toBe("settled");
    expect(state(spent, coin("b", A, { script: S.disputeScript }))).toBe("none");
    expect(state(spent, coin("b", A, { script: S.disputeScript, isSpent: true }))).toBe("none");
    expect(state(coin("a", A, { isSwept: true }))).toBe("none");
  });

  it("follows a renewal: the old coin settled, the new one held", () => {
    expect(state(coin("a", A, { settledBy: "12".repeat(32) }), coin("b", A))).toBe("held");
  });
});
