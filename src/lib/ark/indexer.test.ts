import { describe, expect, it } from "vitest";
import { withTimeouts, type WatchIndexer } from "./indexer";

const source = (read: () => Promise<never> | Promise<{ vtxos: []; txs: [] }>) =>
  ({ getVtxos: read, getVirtualTxs: read }) as unknown as WatchIndexer;

describe("withTimeouts", () => {
  it("rejects a read that does not settle", async () => {
    const slow = withTimeouts(
      source(() => new Promise<never>(() => {})),
      10
    );
    await expect(slow.getVtxos({ scripts: [], pageIndex: 0, pageSize: 500 })).rejects.toThrow(
      /timed out/
    );
    await expect(slow.getVirtualTxs([])).rejects.toThrow(/timed out/);
  });

  it("passes an answer through", async () => {
    const fast = withTimeouts(
      source(async () => ({ vtxos: [], txs: [] })),
      1000
    );
    await expect(fast.getVtxos({ scripts: [], pageIndex: 0, pageSize: 500 })).resolves.toEqual({
      vtxos: [],
      txs: [],
    });
  });
});
