import { describe, expect, it } from "vitest";
import { CHUNK_SIZE, planSync, type WatchItem, type WatchTier } from "./sync-order";

const many = (n: number, tier: WatchTier, from = 0): WatchItem[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${tier}-${from + i}`, tier }));

describe("planSync", () => {
  it("keeps every payment exactly once, in order", () => {
    const items = [...many(30, "due"), ...many(130, "tail"), ...many(5, "due", 30)];
    expect(planSync(items).chunks.flat()).toEqual(items.map((i) => i.id));
  });

  it("never mixes kinds, and cuts each at its own size", () => {
    const { chunks } = planSync([
      ...many(CHUNK_SIZE.money + 1, "money"),
      ...many(CHUNK_SIZE.waiting, "waiting"),
      ...many(1, "tail"),
    ]);
    expect(chunks.map((c) => c.length)).toEqual([CHUNK_SIZE.money, 1, CHUNK_SIZE.waiting, 1]);
  });

  it("answers nothing for nothing", () => {
    expect(planSync([])).toEqual({ chunks: [], troubled: [] });
  });

  it("puts each payment that was hard to read on its own, outside the chunks", () => {
    const [a, b, c, d] = many(4, "money");
    expect(planSync([a, { ...b, troubled: true }, c, { ...d, troubled: true }])).toEqual({
      chunks: [[a.id, c.id]],
      troubled: [[b.id], [d.id]],
    });
  });
});
