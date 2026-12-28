import { Transaction, type Arkade } from "@arkade-os/sdk";
import { base64 } from "@scure/base";
import { beforeAll, describe, expect, it } from "vitest";
import { outpointOf, pickPaymentCoin } from "./coins";
import { deriveContract, offlineClient, type DerivedContract } from "./derive";
import { OPERATOR, PAYMENT_PARAMS } from "./fixtures";
import {
  buildHistory,
  disputeEndOf,
  disputeHeld,
  disputeTxidOf,
  endedOf,
  everFunded,
  isOwnCoinStranded,
  liveOf,
  pickExtraCoin,
  provesDispute,
  readContractHistory,
  receivedState,
  strandedOf,
} from "./history";
import { buildSpend, buildUnsignedTx, type FunctionName } from "./spend";

const P = PAYMENT_PARAMS;
const A = P.amount;
const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const COMMIT = "cc".repeat(32);

let derived: DerivedContract;
/** A spend this app builds of a coin with `value`, as the indexer would show it. */
const built = new Map<string, { spentBy: string; arkTxId: string; psbt: string }>();
const key = (fn: string, at: string) => `${fn}@${at}`;

beforeAll(async () => {
  derived = await deriveContract(P, OPERATOR);
  const offline = async () => {
    throw new Error("offline");
  };
  const client: Arkade = await offlineClient(OPERATOR, {
    indexer: { getVtxos: offline, getVirtualTxs: offline } as never,
  });
  const make = async (fn: FunctionName, at: "open" | "disputed", split?: number) => {
    const spend = buildSpend(fn, {
      params: P,
      at,
      vtxo: {
        txid: "aa".repeat(32),
        vout: 0,
        value: A,
        script: at === "open" ? derived.script : derived.disputeScript,
        sourceTx: new Uint8Array([2, 0, 0, 0]),
      },
      disputeScript: derived.disputeScript,
      ...(split === undefined ? {} : { split: { merchantShare: split } }),
    });
    const { arkTx, checkpoints } = await buildUnsignedTx(client, spend);
    built.set(key(fn, at), {
      spentBy: checkpoints[0].id,
      arkTxId: arkTx.id,
      psbt: base64.encode((arkTx as Transaction).toPSBT()),
    });
  };
  await make("release", "open");
  await make("claim", "open");
  await make("refund", "open");
  await make("dispute", "open");
  await make("fallback", "disputed");
  await make("arbitrate", "disputed", 50_000);
  await make("refund", "disputed");
  await make("partialRefund", "disputed", 50_000);
});

type Extra = Record<string, unknown>;
const coin = (id: string, extra: Extra = {}) => ({
  txid: id.repeat(64),
  vout: 0,
  value: A,
  script: derived.script,
  createdAt: new Date(NOW - 60_000),
  expiresAt: new Date(NOW + 6 * DAY),
  isPreconfirmed: true,
  ...extra,
});
const atDisputed = (id: string, extra: Extra = {}) =>
  coin(id, { script: derived.disputeScript, ...extra });
const spentBy = (fn: FunctionName, at: "open" | "disputed" = "open") => {
  const { spentBy: checkpoint, arkTxId } = built.get(key(fn, at))!;
  return { isSpent: true, spentBy: checkpoint, arkTxId };
};
/** Every transaction this test built is readable, unless `txs` says otherwise. */
const history = (coins: ReturnType<typeof coin>[], txs?: Map<string, string>) =>
  buildHistory(
    { params: P, derived },
    coins,
    txs ?? new Map([...built.values()].map((t) => [t.arkTxId, t.psbt])),
    NOW
  );
const received = (
  coins: ReturnType<typeof coin>[],
  sinceMs = NOW - DAY,
  txs?: Map<string, string>
) => receivedState(history(coins, txs), P, sinceMs, NOW).state;

describe("buildHistory", () => {
  it("names what became of each coin from the network alone", () => {
    const fate = (c: ReturnType<typeof coin>) => history([c])[0].fate;
    expect(fate(coin("1"))).toBe("live");
    expect(fate(coin("1", spentBy("release")))).toBe("release");
    expect(fate(coin("1", spentBy("claim")))).toBe("claim");
    expect(fate(coin("1", spentBy("refund")))).toBe("refund");
    expect(fate(coin("1", spentBy("dispute")))).toBe("dispute");
    expect(fate(atDisputed("1", spentBy("fallback", "disputed")))).toBe("fallback");
    expect(fate(coin("1", { isUnrolled: true }))).toBe("unrolled");
    expect(fate(coin("1", { isSwept: true }))).toBe("expired");
    expect(fate(coin("1", { isSpent: true }))).toBe("unknown");
    expect(fate(coin("1", { settledBy: COMMIT }))).toBe("unknown");
    expect(fate(coin("1", { assets: [{ assetId: "x", amount: BigInt(1) }] }))).toBe("asset");
    expect(history([coin("1", { script: "5120" + "00".repeat(32) })])).toEqual([]);
  });

  it("dates a renewed coin from the first one, not from its renewal", () => {
    const old = coin("1", { createdAt: new Date(NOW - 3 * DAY), settledBy: COMMIT });
    const renewed = coin("2", {
      createdAt: new Date(NOW - 1_000),
      commitmentTxIds: [COMMIT],
      isPreconfirmed: false,
    });
    const [first, second] = history([renewed, old]);
    expect(first.fate).toBe("renew");
    expect(second).toMatchObject({ fate: "live", firstSeenMs: NOW - 3 * DAY });
  });

  it("concludes nothing when the spending transaction cannot be read", async () => {
    const spent = coin("1", spentBy("release"));
    const client = {
      indexer: {
        getVtxos: async () => ({ vtxos: [spent, coin("2")] }),
        getVirtualTxs: async () => {
          throw new Error("down");
        },
      },
    };
    const read = await readContractHistory(client as never, { params: P, derived });
    expect(read.map((c) => c.fate)).toEqual(["unknown", expect.stringMatching(/live|expired/)]);
  });
});

describe("receivedState", () => {
  it("is held only for the whole amount, live, open, and not about to expire", () => {
    expect(received([coin("1")])).toBe("held");
    expect(received([coin("1", { value: A - 1 })])).toBe("none");
    expect(received([coin("1", { expiresAt: new Date(NOW + 3_600_000) })])).toBe("none");
    expect(received([coin("1", { expiresAt: undefined })])).toBe("none");
    expect(received([atDisputed("1")])).toBe("none");
    expect(received([])).toBe("none");
  });

  it("is settled only by a release or a claim that was read", () => {
    expect(received([coin("1", spentBy("release"))])).toBe("settled");
    expect(received([coin("1", spentBy("claim"))])).toBe("settled");
    expect(received([coin("1", spentBy("refund"))])).toBe("none");
    expect(received([coin("1", spentBy("dispute"))])).toBe("none");
    // The spend is known, its transaction not: it may be a dispute whose coin is not indexed yet.
    expect(received([coin("1", spentBy("release"))], NOW - DAY, new Map())).toBe("none");
    expect(received([coin("1", { isUnrolled: true })])).toBe("none");
    expect(received([coin("1", { settledBy: COMMIT })])).toBe("none");
    expect(received([coin("1", { isSpent: true })])).toBe("none");
  });

  it("does not count money older than the sale, renewed or not", () => {
    const since = NOW - 5 * 60_000;
    const old = { createdAt: new Date(since - 1) };
    expect(receivedState(history([coin("1", old)]), P, since, NOW)).toEqual({
      state: "none",
      old: true,
    });
    expect(received([coin("1", { ...old, ...spentBy("release") })], since)).toBe("none");
    const renewed = [
      coin("1", { ...old, settledBy: COMMIT }),
      coin("2", { createdAt: new Date(NOW), commitmentTxIds: [COMMIT], isPreconfirmed: false }),
    ];
    expect(received(renewed, since)).toBe("none");
    expect(received([coin("1", { createdAt: new Date(since) })], since)).toBe("held");
  });
});

describe("pickExtraCoin", () => {
  const extra = () => coin("b");
  const pick = (others: ReturnType<typeof coin>[], txs?: Map<string, string>) =>
    pickExtraCoin(history([...others, extra()], txs), outpointOf(extra())).coin.txid;

  it("refuses a lone coin: it is the payment, whatever the gateway calls it", () => {
    expect(() => pick([])).toThrow(/the payment itself/);
    expect(() => pick([coin("1", { value: 500 })])).toThrow(/the payment itself/);
    // Spends that do not end a payment, or are not known to.
    expect(() => pick([coin("1", spentBy("release"))], new Map())).toThrow(/the payment itself/);
    expect(() => pick([coin("1", { isUnrolled: true })])).toThrow(/the payment itself/);
    expect(() => pick([coin("1", spentBy("dispute"))])).toThrow(/the payment itself/);
  });

  it("refuses the renewed payment itself", () => {
    const old = coin("1", { settledBy: COMMIT });
    const renewed = coin("b", { commitmentTxIds: [COMMIT], isPreconfirmed: false });
    expect(() => pickExtraCoin(history([old, renewed]), outpointOf(renewed))).toThrow(
      /the payment itself/
    );
  });

  it("takes it next to the payment's coin, or after the payment ended", () => {
    const id = extra().txid;
    expect(pick([coin("1")])).toBe(id);
    expect(pick([atDisputed("1")])).toBe(id);
    for (const fn of ["release", "claim", "refund"] as const) {
      expect(pick([coin("1", spentBy(fn))])).toBe(id);
    }
    expect(pick([atDisputed("1", spentBy("arbitrate", "disputed"))])).toBe(id);
  });

  it("refuses one that is gone", () => {
    expect(() => pickExtraCoin(history([coin("1")]), outpointOf(extra()))).toThrow(/no longer/);
    const spent = coin("b", spentBy("refund"));
    expect(() => pickExtraCoin(history([coin("1"), spent]), outpointOf(spent))).toThrow(
      /no longer/
    );
  });
});

describe("endedOf", () => {
  it("lists the coins whose end is known, and no other", () => {
    const ended = [coin("1", spentBy("refund")), coin("2", spentBy("claim"))];
    const others = [
      coin("3"),
      coin("4", { isUnrolled: true }),
      coin("5", { isSwept: true }),
      coin("6", { settledBy: COMMIT }),
      coin("7", spentBy("dispute")),
    ];
    expect(endedOf(history([...ended, ...others]))).toEqual(ended.map(outpointOf));
    // The transaction that spent it cannot be read: nothing is concluded.
    expect(endedOf(history(ended, new Map()))).toEqual([]);
  });
});

describe("strandedOf", () => {
  it("is funded money put on-chain before anything moved it", () => {
    const own = coin("1", { isUnrolled: true });
    expect(strandedOf(history([coin("2"), own]))).toBe(own);
    expect(strandedOf(history([atDisputed("1", { isUnrolled: true })]))).not.toBeNull();
    expect(strandedOf(history([coin("1")]))).toBeNull();
    expect(strandedOf(history([coin("1", { value: 500, isUnrolled: true })]))).toBeNull();
    // Unrolled after it was spent or renewed: the money had moved on.
    const moved = [spentBy("release"), { settledBy: COMMIT }];
    for (const extra of moved) {
      expect(strandedOf(history([coin("1", { ...extra, isUnrolled: true })]))).toBeNull();
    }
    // Nothing is offered on it.
    expect(liveOf(history([own]))).toEqual([]);
  });
});

describe("isOwnCoinStranded", () => {
  const both = () => [coin("1", { isUnrolled: true }), coin("2")];
  it("is about the coin the gateway follows, whatever sits beside it", () => {
    const [gone, live] = both();
    expect(isOwnCoinStranded(history([gone, live]), outpointOf(gone))).toBe(true);
    expect(isOwnCoinStranded(history([gone, live]), outpointOf(live))).toBe(false);
  });
  it("without a followed coin, is true only when no other one is left", () => {
    const [gone, live] = both();
    expect(isOwnCoinStranded(history([gone]), null)).toBe(true);
    expect(isOwnCoinStranded(history([gone, live]), null)).toBe(false);
    expect(isOwnCoinStranded(history([live]), null)).toBe(false);
  });
});

describe("everFunded and provesDispute", () => {
  it("count funded coins only, spent ones included", () => {
    expect(everFunded(history([]))).toBe(false);
    expect(everFunded(history([coin("1", { value: 500 })]))).toBe(false);
    expect(everFunded(history([coin("1", spentBy("refund"))]))).toBe(true);
    expect(provesDispute(history([coin("1")]))).toBe(false);
    // 400 sats sent to the disputed script by anyone prove nothing.
    expect(provesDispute(history([atDisputed("1", { value: 400 })]))).toBe(false);
    expect(provesDispute(history([atDisputed("1")]))).toBe(true);
    expect(provesDispute(history([atDisputed("1", spentBy("fallback", "disputed"))]))).toBe(true);
  });
});

describe("disputeEndOf", () => {
  const ended = (id: string, fn: FunctionName) => atDisputed(id, spentBy(fn, "disputed"));
  const at = (id: string) => `${id.repeat(64)}:0`;

  it("is how the disputed coin was spent, read from the network", () => {
    for (const fn of ["arbitrate", "fallback", "refund", "partialRefund"] as const) {
      expect(disputeEndOf(history([ended("1", fn)]), at("1"))).toBe(fn);
    }
  });

  it("is null while a disputed coin is live, on-chain or spent by an unread transaction", () => {
    expect(disputeEndOf(history([atDisputed("1")]), at("1"))).toBeNull();
    expect(disputeEndOf(history([atDisputed("1", { isUnrolled: true })]), at("1"))).toBeNull();
    expect(disputeEndOf(history([ended("1", "arbitrate")], new Map()), at("1"))).toBeNull();
    expect(disputeEndOf(history([]), null)).toBeNull();
  });

  it("ignores the end of an open coin and of dust", () => {
    expect(disputeEndOf(history([coin("1", spentBy("refund"))]), at("1"))).toBeNull();
    const dust = atDisputed("1", { value: 400, ...spentBy("refund", "disputed") });
    expect(disputeEndOf(history([dust]), at("1"))).toBeNull();
  });

  it("with several, is the end of the coin the gateway follows, or the one they share", () => {
    const both = history([ended("1", "arbitrate"), ended("2", "fallback")]);
    expect(disputeEndOf(both, at("2"))).toBe("fallback");
    expect(disputeEndOf(both, null)).toBeNull();
    const same = history([ended("1", "fallback"), ended("2", "fallback")]);
    expect(disputeEndOf(same, null)).toBe("fallback");
    // A second one still there: not over, whatever outpoint the gateway names.
    const half = history([ended("1", "fallback"), atDisputed("2")]);
    expect(disputeEndOf(half, at("1"))).toBeNull();
  });
});

describe("disputeHeld", () => {
  it("is true also when it cannot be told which of the live coins is the payment", () => {
    const two = history([atDisputed("1"), atDisputed("2")]);
    const pick = () =>
      pickPaymentCoin({
        coins: liveOf(two),
        params: P,
        hint: `${"3".repeat(64)}:0`,
        at: "disputed",
      });
    expect(pick).toThrow(expect.objectContaining({ reason: "ambiguous" }));
    expect(disputeHeld(two)).toBe(true);
  });

  it("is false for an open coin, dust, and a coin that is spent or on-chain", () => {
    const spent = atDisputed("2", spentBy("fallback", "disputed"));
    const unrolled = atDisputed("4", { isUnrolled: true });
    expect(
      disputeHeld(history([coin("1"), spent, atDisputed("3", { value: 400 }), unrolled]))
    ).toBe(false);
  });
});

describe("disputeTxidOf", () => {
  it("is the dispute transaction, not the commitment that renewed the coin", () => {
    const { arkTxId } = built.get(key("dispute", "open"))!;
    const spent = coin("1", spentBy("dispute"));
    expect(disputeTxidOf(history([spent]), { txid: arkTxId })).toBe(arkTxId);
    expect(disputeTxidOf(history([spent]), { txid: COMMIT })).toBe(arkTxId);
    expect(disputeTxidOf(history([spent], new Map()), { txid: COMMIT })).toBeNull();
    expect(disputeTxidOf(history([]), { txid: COMMIT })).toBeNull();
  });
});
