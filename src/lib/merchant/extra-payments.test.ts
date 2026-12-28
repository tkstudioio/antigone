import { describe, expect, it } from "vitest";

import type { CoinFate, PastCoin } from "@/lib/contract/history";
import { extraPayments, extrasUnderReview } from "./extra-payments";

const ref = (id: string) => `${id.repeat(64)}:0`;
const extra = (id: string) => ({ outpoint: ref(id), value: 1000 });
const network = (
  fates: Record<string, CoinFate>,
  underReview: ReturnType<typeof extra>[] = []
) => ({
  fates: Object.fromEntries(Object.entries(fates).map(([id, fate]) => [ref(id), fate])),
  underReview,
});

describe("extraPayments", () => {
  const states = (fate: CoinFate) =>
    extraPayments([extra("b")], network({ a: "live", b: fate }), null).extras.map((e) => e.state);

  it("offers a refund only of a coin found live", () => {
    expect(states("live")).toEqual(["refundable"]);
    for (const fate of ["expired", "asset", "unrolled"] as const) {
      expect(states(fate)).toEqual(["stuck"]);
    }
    for (const fate of ["unknown", "renew"] as const) expect(states(fate)).toEqual(["unchecked"]);
    expect(extraPayments([extra("b")], network({}), null).extras[0].state).toBe("unchecked");
    expect(extraPayments([extra("b")], undefined, null).extras[0].state).toBe("unchecked");
  });

  it("drops the ones already paid out or given back, whatever the gateway lists", () => {
    for (const fate of ["refund", "claim", "release", "dispute"] as const) {
      expect(states(fate)).toEqual([]);
    }
    const two = extraPayments([extra("b"), extra("c")], network({ b: "refund", c: "live" }), null);
    expect(two.extras).toEqual([{ ...extra("c"), state: "refundable" }]);
    expect(two.rows).toEqual(two.extras);
  });

  it("offers no refund that would be refused: of the only payment the network still accounts for", () => {
    const states = (own: CoinFate) => {
      const facts = network({ a: own, b: "live" });
      const reviewed = network({ a: own, d: "live" }, [extra("d")]);
      return [
        ...extraPayments([extra("b")], facts, null).extras,
        ...extraPayments([], reviewed, null).extras,
      ].map((e) => e.state);
    };
    for (const own of ["expired", "asset", "unrolled"] as const) {
      expect(states(own)).toEqual(["stuck", "stuck"]);
    }
    // What became of the other is not known: nor is this one's case.
    expect(states("unknown")).toEqual(["unchecked", "unchecked"]);
    expect(states("release")).toEqual(["refundable", "review"]);
  });

  it("adds the ones under review, which the gateway does not list", () => {
    expect(extraPayments([], network({ a: "live", d: "live" }, [extra("d")]), null).extras).toEqual(
      [{ ...extra("d"), state: "review" }]
    );
  });

  it("keeps the row of an open refund dialog, without counting it", () => {
    const refunding = { ...extra("b"), state: "refundable" as const };
    for (const listed of [[], [extra("b")]]) {
      const { extras, rows } = extraPayments(listed, network({ b: "refund" }), refunding);
      expect(extras).toEqual([]);
      expect(rows).toEqual([refunding]);
    }
    expect(extraPayments([extra("b")], network({ b: "live" }), refunding).rows).toHaveLength(1);
  });
});

describe("extrasUnderReview", () => {
  const coin = (id: string, fate: CoinFate, at: "open" | "disputed", more = {}) =>
    ({
      coin: { txid: id.repeat(64), vout: 0, value: 1000, ...more },
      fate,
      at,
      funded: true,
    }) as unknown as PastCoin;
  const other = coin("d", "live", "disputed");
  const found = (history: PastCoin[], own: string | null = ref("a")) =>
    extrasUnderReview(history, own).map((e) => e.outpoint);

  it("finds the other one, also beside the payment's own", () => {
    expect(found([coin("a", "live", "open"), other])).toEqual([ref("d")]);
    expect(found([coin("a", "live", "disputed"), other])).toEqual([ref("d")]);
    expect(found([coin("a", "release", "open"), other])).toEqual([ref("d")]);
  });

  it("never takes the payment's own for an extra one", () => {
    const moved = coin("a", "dispute", "open", { arkTxId: "d".repeat(64) });
    expect(found([moved, other])).toEqual([]);
    expect(found([other], ref("d"))).toEqual([]);
    // Its own is not known: nothing is concluded.
    expect(found([other], null)).toEqual([]);
    expect(found([other])).toEqual([]);
    for (const fate of ["unknown", "renew"] as const) {
      expect(found([coin("a", fate, "open"), other])).toEqual([]);
    }
  });

  it("counts neither dust nor what already ended", () => {
    const own = coin("a", "live", "open");
    expect(found([own, { ...other, funded: false }])).toEqual([]);
    expect(found([own, coin("d", "fallback", "disputed")])).toEqual([]);
  });
});
