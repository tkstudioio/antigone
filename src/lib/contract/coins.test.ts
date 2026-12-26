import { describe, expect, it } from "vitest";
import {
  PaymentCoinError,
  isReviewedValue,
  liveCoins,
  outpointOf,
  defaultCoin,
  pickPaymentCoin,
  readPaymentCoins,
  receiptCoins,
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

  it("lets the hint choose among several funded coins, and refuses a false one", () => {
    const coins = [open(main), open(other)];
    expect(pick(coins, outpointOf(other)).coin).toBe(other);
    expect(() => pick(coins, outpointOf(dust))).toThrow(PaymentCoinError);
    // No hint at all: the watcher's own rule, never the gateway's silence.
    expect(pick(coins, null).coin).toBe(main);
  });

  it("looks only in the contract asked for", () => {
    expect(pick([open(main), disputed(other)], outpointOf(main), "disputed").coin).toBe(other);
    expect(() => pick([open(main)], outpointOf(main), "disputed")).toThrow(/no funds/);
  });

  // Anyone can send a few hundred sats to either address: a verdict signed on them would leave the
  // real dispute undecided.
  it("never takes a coin that is not funded, even when the hint names it", () => {
    for (const home of [open, disputed]) {
      expect(() => pick([home(dust)], outpointOf(dust))).toThrow(/smaller than the payment/);
      expect(() => pick([home(dust)], outpointOf(dust), "disputed")).toThrow(PaymentCoinError);
    }
    const short = coin("d", A - 801);
    expect(() => pick([disputed(short)], outpointOf(short), "disputed")).toThrow(PaymentCoinError);
    expect(pick([disputed(coin("d", A - 800))], null, "disputed").coin.value).toBe(A - 800);
  });
});

describe("isReviewedValue", () => {
  it("allows only what renewals may have taken", () => {
    expect(isReviewedValue(P, A - 800, A)).toBe(true);
    expect(isReviewedValue(P, A - 801, A)).toBe(false);
    expect(isReviewedValue(P, 500, A)).toBe(false);
  });
});

describe("receiptCoins", () => {
  const tracked = coin("a", A);
  const second = coin("b", A);
  const dust = coin("c", 500);

  it("acts on the coin the watcher follows, and lists every funded coin", () => {
    expect(receiptCoins([dust, second, tracked], P, outpointOf(tracked))).toEqual({
      coin: tracked,
      funded: [second, tracked],
    });
  });

  it("acts on the tracked coin even when underpaid (it can still be renewed)", () => {
    const short = coin("d", A - 500);
    expect(receiptCoins([short], P, outpointOf(short)).coin).toBe(short);
  });

  it("a false hint, or a stranger's dust it names, hides nothing", () => {
    expect(receiptCoins([dust, second], P, outpointOf(dust)).coin).toBe(second);
    expect(receiptCoins([dust, second], P, `${"e".repeat(64)}:0`).coin).toBe(second);
    expect(receiptCoins([dust], P, outpointOf(dust))).toEqual({ coin: null, funded: [] });
  });
});

describe("defaultCoin (the watcher's rule)", () => {
  const at = (ms: number, extra: object = {}) => ({ createdAt: new Date(ms), ...extra });

  it("prefers the oldest sound coin with the whole amount, then the oldest funded one", () => {
    const short = coin("1", A - 500, at(1));
    const dying = coin("2", A, at(2, { expiresAt: new Date(NOW + 3_600_000) }));
    const whole = coin("3", A, at(3));
    const later = coin("4", A, at(4));
    expect(defaultCoin([later, whole, dying, short], P, NOW)).toBe(whole);
    expect(defaultCoin([dying, short], P, NOW)).toBe(short);
    expect(defaultCoin([coin("5", 500)], P, NOW)).toBeNull();
  });

  it("breaks a tie by outpoint", () => {
    expect(defaultCoin([coin("b", A), coin("a", A)], P, NOW)?.txid[0]).toBe("a");
  });
});
