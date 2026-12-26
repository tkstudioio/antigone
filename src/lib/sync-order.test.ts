import { describe, expect, it } from "vitest";
import type { WatchRow } from "@/lib/backend/mutations-sync";
import { syncOrder } from "./sync-order";

type Row = Pick<WatchRow, "id" | "status" | "coinOutpoint" | "extraCoins">;
const row = (id: string, status: Row["status"], coinOutpoint: string | null = null): Row => ({
  id,
  status,
  coinOutpoint,
  extraCoins: null,
});
const many = (n: number, status: Row["status"]) =>
  Array.from({ length: n }, (_, i) => row(`${status}-${i}`, status));
const ids = (rows: Row[]) => rows.map((r) => r.id);

describe("syncOrder", () => {
  it("keeps every payment exactly once, in chunks", () => {
    const rows = [...many(7, "paid"), ...many(5, "awaiting_payment")];
    const chunks = syncOrder(rows, 3, () => 0.5);
    expect(ids(chunks.flat()).sort()).toEqual(ids(rows).sort());
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(3);
  });

  it("a flood of unpaid checkouts does not push back the payments holding coins", () => {
    const chunks = syncOrder(
      [...many(100, "awaiting_payment"), ...many(4, "paid"), row("under", "expired", "aa:0")],
      5,
      () => 0
    );
    expect(ids(chunks[0])).toEqual(["paid-0", "paid-1", "paid-2", "paid-3", "under"]);
  });

  it("nor the other way round: unpaid checkouts get one chunk in three", () => {
    const chunks = syncOrder([...many(100, "paid"), ...many(5, "awaiting_payment")], 5, () => 0);
    expect(chunks[2][0].status).toBe("awaiting_payment");
  });

  it("starts at a different place from run to run", () => {
    const rows = many(10, "paid");
    expect(syncOrder(rows, 5, () => 0)[0][0].id).toBe("paid-0");
    expect(syncOrder(rows, 5, () => 0.5)[0][0].id).toBe("paid-5");
  });
});
