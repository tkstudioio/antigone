import { readFileSync, readdirSync } from "node:fs";
import { base64 } from "@scure/base";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  buyerAmountOf,
  classifySpend,
  renewalOf,
  supportsPartialRefund,
  type ContractLeaves,
  type SpendFunction,
  type WatchedCoin,
  type WatchedContract,
} from "./classify";
import { deriveContract, offlineClient, type DeriveOperator } from "./derive";
import { OPERATOR, PAYMENT_PARAMS } from "./fixtures";
import type { PaymentParams } from "./params";
import { buildSpend, buildUnsignedTx } from "./spend";
import { CONTRACT_VERSIONS, CURRENT_VERSION } from "./versions";

// The recorded mutinynet spends ran on the first contract version (release = merchant + buyer +
// operator), frozen in contracts/archive/v1: the fixtures derive with it.
const V1 = CONTRACT_VERSIONS.find((v) => v.label === "v1")!;

// Real spends of the payment contract on mutinynet (Task 2.2 runs), regenerated in Task 2.7: see
// docs/contract/spike-findings.md "Fixtures". No network here: everything is in the JSON files.
type TxFixture = {
  name: string;
  contract: "open" | "disputed";
  function: SpendFunction;
  ranOn: string;
  leafFromFinalArtifact: boolean;
  /**
   * Set when the spend ran on the artifact before `partialRefund` was added: that change moved
   * the disputed contract's code hash (so the `dispute` leaf, which embeds it) and the
   * `arbitrate` leaf's code. The recorded leaf is still what the old contract revealed.
   */
  supersededBy?: string;
  params: PaymentParams;
  unknownParams: string[];
  operator: DeriveOperator;
  coin: WatchedCoin;
  leaf: string;
  outputs: { script: string; amount: number }[];
  psbt: string;
};
type RenewFixture = {
  name: string;
  params: PaymentParams;
  operator: DeriveOperator;
  vtxos: WatchedCoin[];
};

const DIR = join(__dirname, "__fixtures__");
const read = <T>(file: string) => JSON.parse(readFileSync(join(DIR, file), "utf8")) as T;
const txFixtures = readdirSync(DIR)
  .filter((file) => file.endsWith(".json") && file !== "open.renew.json")
  .map((file) => read<TxFixture>(file));
const renew = read<RenewFixture>("open.renew.json");

const derived = new Map<string, Awaited<ReturnType<typeof deriveContract>>>();
beforeAll(async () => {
  for (const f of txFixtures) derived.set(f.name, await deriveContract(f.params, f.operator, V1));
});

/**
 * The payment as the server stores it. Scripts: the fixture's own coin (and, for the dispute, the
 * coin it created), because `paymentRef` is unknown for most fixtures and so the derived
 * addresses cannot match. Leaves: derived from the fixture's params with the final artifact; when
 * the spend ran on an older contract commit (or its leaf needs the unknown `paymentRef`), the
 * spent function's leaf is the one the transaction revealed.
 */
function watched(f: TxFixture): WatchedContract {
  const d = derived.get(f.name)!;
  const leaves: ContractLeaves = {
    open: { ...d.leaves.open },
    disputed: { ...d.leaves.disputed },
  };
  if (!f.leafFromFinalArtifact) leaves[f.contract][f.function] = f.leaf;
  const openScript = f.contract === "open" ? f.coin.script : d.script;
  const disputeScript =
    f.contract === "disputed"
      ? f.coin.script
      : f.function === "dispute"
        ? f.outputs[0].script
        : d.disputeScript;
  return { params: f.params, openScript, disputeScript, leaves };
}

const tx = (f: TxFixture) => ({ kind: "arkade-tx" as const, psbt: f.psbt });

describe("fixtures", () => {
  it("cover every function the watcher must tell apart", () => {
    const seen = new Set(txFixtures.map((f) => `${f.contract}.${f.function}`));
    for (const fn of [
      "open.release",
      "open.claim",
      "open.refund",
      "open.bounce",
      "open.dispute",
      "disputed.arbitrate",
      "disputed.fallback",
      "disputed.refund",
    ]) {
      expect(seen).toContain(fn);
    }
  });

  it.each(txFixtures.filter((f) => f.leafFromFinalArtifact).map((f) => [f.name, f]))(
    "%s: the final artifact, with the recorded params, reproduces the revealed leaf",
    (_name, f) => {
      expect(derived.get(f.name)!.leaves[f.contract][f.function]).toBe(f.leaf);
    }
  );

  it.each(txFixtures.filter((f) => !f.leafFromFinalArtifact).map((f) => [f.name, f]))(
    "%s: the final artifact does not reproduce its leaf (older commit or unknown paymentRef)",
    (_name, f) => {
      expect(
        f.ranOn !== "9085d53" || f.unknownParams.includes("paymentRef") || f.supersededBy
      ).toBeTruthy();
      expect(derived.get(f.name)!.leaves[f.contract][f.function]).not.toBe(f.leaf);
    }
  );
});

describe("classifySpend on an Arkade transaction", () => {
  it.each(txFixtures.map((f) => [f.name, f.function, f]))("%s → %s", (_name, expected, f) => {
    expect(classifySpend(watched(f), f.coin, tx(f))).toBe(expected);
  });

  it("tells release from claim by the leaf, though their outputs are identical", () => {
    const release = txFixtures.find((f) => f.name === "open.release")!;
    const claim = txFixtures.find((f) => f.name === "open.claim")!;
    expect(release.outputs.map((o) => o.amount)).toEqual(claim.outputs.map((o) => o.amount));
    expect(release.outputs[0].script).toBe(claim.outputs[0].script);
    const contract = watched(release);
    expect(contract.leaves.open.claim).not.toBe(release.leaf);
    expect(classifySpend(contract, release.coin, tx(release))).toBe("release");

    // The same transaction, had the payment's release leaf been another one: not a claim.
    const otherRelease = { ...contract.leaves.open, release: "51" };
    expect(
      classifySpend(
        { ...contract, leaves: { ...contract.leaves, open: otherRelease } },
        release.coin,
        tx(release)
      )
    ).toBe("unknown");
  });

  it("tells refund from bounce by the leaf, though their outputs have the same shape", () => {
    const refund = txFixtures.find((f) => f.name === "open.refund")!;
    const bounce = txFixtures.find((f) => f.name === "open.bounce")!;
    expect(refund.outputs[0].script).toBe(bounce.outputs[0].script);
    expect(refund.outputs).toHaveLength(bounce.outputs.length);
    expect(classifySpend(watched(refund), refund.coin, tx(refund))).toBe("refund");
    expect(classifySpend(watched(bounce), bounce.coin, tx(bounce))).toBe("bounce");
  });

  it("is unknown when the leaf belongs to another payment", () => {
    const claim = txFixtures.find((f) => f.name === "open.claim")!;
    const other = txFixtures.find((f) => f.name === "open.claim-short")!;
    // Same keys and amounts, another claimAt: another claim leaf.
    const contract = { ...watched(other), openScript: claim.coin.script };
    expect(contract.leaves.open.claim).not.toBe(claim.leaf);
    expect(classifySpend(contract, claim.coin, tx(claim))).toBe("unknown");
  });

  it("is unknown when the coin is not one of the payment's scripts", () => {
    const claim = txFixtures.find((f) => f.name === "open.claim")!;
    const coin = { ...claim.coin, script: "5120" + "11".repeat(32) };
    expect(classifySpend(watched(claim), coin, tx(claim))).toBe("unknown");
  });

  it("is unknown when the transaction is not the one that spent the coin", () => {
    const claim = txFixtures.find((f) => f.name === "open.claim")!;
    const bounce = txFixtures.find((f) => f.name === "open.bounce")!;
    expect(classifySpend(watched(claim), claim.coin, tx(bounce))).toBe("unknown");
    expect(
      classifySpend(watched(claim), { ...claim.coin, spentBy: "00".repeat(32) }, tx(claim))
    ).toBe("unknown");
  });

  it("is unknown when the outputs do not pay the payment's parties", () => {
    const claim = txFixtures.find((f) => f.name === "open.claim")!;
    const contract = watched(claim);
    const tampered = {
      ...contract,
      params: { ...contract.params, merchantScript: "5120" + "22".repeat(32) },
    };
    expect(classifySpend(tampered, claim.coin, tx(claim))).toBe("unknown");

    const dispute = txFixtures.find((f) => f.name === "open.dispute")!;
    const elsewhere = { ...watched(dispute), disputeScript: "5120" + "33".repeat(32) };
    expect(classifySpend(elsewhere, dispute.coin, tx(dispute))).toBe("unknown");
  });

  it("is unknown for an unreadable transaction", () => {
    const claim = txFixtures.find((f) => f.name === "open.claim")!;
    expect(
      classifySpend(watched(claim), claim.coin, { kind: "arkade-tx", psbt: "not a psbt" })
    ).toBe("unknown");
  });
});

describe("classifySpend on a batch (renewal)", () => {
  const [before, after] = renew.vtxos;
  const contract = (): WatchedContract => ({
    params: renew.params,
    openScript: before.script,
    disputeScript: "5120" + "44".repeat(32),
    leaves: { open: {}, disputed: {} },
  });

  it("is renew: the coin settled by a commitment, a new coin with the same script", () => {
    expect(before.settledBy).toBeTruthy();
    expect(after.commitmentTxIds).toContain(before.settledBy);
    expect(after.value).toBe(before.value - 2);
    expect(classifySpend(contract(), before, { kind: "batch", successors: [after] })).toBe("renew");
  });

  it("is unknown without a successor in that commitment", () => {
    expect(classifySpend(contract(), before, { kind: "batch", successors: [] })).toBe("unknown");
    const elsewhere = { ...after, commitmentTxIds: ["ab".repeat(32)] };
    expect(classifySpend(contract(), before, { kind: "batch", successors: [elsewhere] })).toBe(
      "unknown"
    );
  });

  it("is unknown when the successor has another script or lost more than maxRenewFee", () => {
    const moved = { ...after, script: "5120" + "55".repeat(32) };
    expect(classifySpend(contract(), before, { kind: "batch", successors: [moved] })).toBe(
      "unknown"
    );
    const shrunk = { ...after, value: before.value - renew.params.maxRenewFee - 1 };
    expect(classifySpend(contract(), before, { kind: "batch", successors: [shrunk] })).toBe(
      "unknown"
    );
  });

  it("is unknown when the coin was not settled by a commitment", () => {
    const unsettled = { ...before, settledBy: undefined };
    expect(classifySpend(contract(), unsettled, { kind: "batch", successors: [after] })).toBe(
      "unknown"
    );
  });
});

describe("renewalOf: coins renewed in the same commitment", () => {
  // maxRenewFee 200; the payment's coin and an extra coin at the same script.
  const SCRIPT = "5120" + "12".repeat(32);
  const C = "c0".repeat(32);
  const contract = (): WatchedContract => ({
    params: { ...renew.params, maxRenewFee: 200 },
    openScript: SCRIPT,
    disputeScript: "5120" + "34".repeat(32),
    leaves: { open: {}, disputed: {} },
  });
  let n = 0;
  const old = (value: number): WatchedCoin => ({
    txid: (++n).toString(16).padStart(64, "0"),
    vout: 0,
    value,
    script: SCRIPT,
    settledBy: C,
    commitmentTxIds: ["aa".repeat(32)],
  });
  const fresh = (value: number): WatchedCoin => ({
    txid: (++n).toString(16).padStart(64, "0"),
    vout: 0,
    value,
    script: SCRIPT,
    commitmentTxIds: [C],
  });

  it("follows the only candidate", () => {
    const mine = old(100_000);
    const next = fresh(99_998);
    expect(renewalOf(contract(), mine, [mine, next])).toEqual({ kind: "renewed", coin: next });
  });

  it("pairs each coin with its own renewal when only one pairing works", () => {
    // Both new coins fit the payment's coin, but 99,998 cannot be the extra coin's (more than it).
    const mine = old(100_000);
    const extra = old(99_900);
    const a = fresh(99_998);
    const b = fresh(99_898);
    const coins = [mine, extra, a, b];
    expect(renewalOf(contract(), mine, coins)).toEqual({ kind: "renewed", coin: a });
    expect(renewalOf(contract(), extra, coins)).toEqual({ kind: "renewed", coin: b });
  });

  it("is ambiguous when the coins could swap roles", () => {
    const mine = old(100_000);
    const extra = old(100_000);
    const a = fresh(99_900);
    const b = fresh(99_850);
    const coins = [mine, extra, a, b];
    expect(renewalOf(contract(), mine, coins).kind).toBe("ambiguous");
    expect(classifySpend(contract(), mine, { kind: "batch", successors: coins })).toBe("unknown");
  });

  it("takes either of two renewals of the same value (interchangeable)", () => {
    const mine = old(100_000);
    const extra = old(100_000);
    const a = fresh(99_900);
    const b = fresh(99_900);
    const first = [a, b].sort((x, y) => x.txid.localeCompare(y.txid))[0];
    expect(renewalOf(contract(), mine, [mine, extra, b, a])).toEqual({
      kind: "renewed",
      coin: first,
    });
  });

  it("does not take a preconfirmed coin (a later payment listing the commitment) as a renewal", () => {
    const mine = old(100_000);
    const later = { ...fresh(100_000), isPreconfirmed: true };
    expect(renewalOf(contract(), mine, [mine, later])).toEqual({ kind: "none" });
    const next = fresh(99_950);
    expect(renewalOf(contract(), mine, [mine, later, next])).toEqual({
      kind: "renewed",
      coin: next,
    });
  });

  it("ignores a stranger's coin that landed at the script in the same commitment", () => {
    const mine = old(100_000);
    const next = fresh(99_950);
    // Dust, a boarded coin, and values just outside what a renewal of `mine` can carry.
    for (const value of [330, 50_000, 99_799, 100_001]) {
      const stranger = fresh(value);
      expect(renewalOf(contract(), mine, [mine, stranger, next])).toEqual({
        kind: "renewed",
        coin: next,
      });
    }
  });

  it("pairs two real renewals next to a stranger's dust coin", () => {
    const mine = old(100_000);
    const extra = old(120_000);
    const a = fresh(99_950);
    const b = fresh(119_900);
    const coins = [mine, extra, fresh(330), b, a];
    expect(renewalOf(contract(), mine, coins)).toEqual({ kind: "renewed", coin: a });
    expect(renewalOf(contract(), extra, coins)).toEqual({ kind: "renewed", coin: b });
  });

  it("is not held up by an unrelated coin of the commitment whose renewal is missing", () => {
    const mine = old(100_000);
    const dust = old(400);
    const next = fresh(100_000);
    expect(renewalOf(contract(), mine, [mine, dust, next])).toEqual({
      kind: "renewed",
      coin: next,
    });
  });

  it("is ambiguous when a stranger's coin could itself be the renewal", () => {
    const mine = old(100_000);
    expect(renewalOf(contract(), mine, [mine, fresh(99_950), fresh(99_900)]).kind).toBe(
      "ambiguous"
    );
  });

  it("is ambiguous while the renewal of an interchangeable coin is not indexed", () => {
    const mine = old(100_000);
    const extra = old(100_000);
    expect(renewalOf(contract(), mine, [mine, extra, fresh(99_950)]).kind).toBe("ambiguous");
  });

  it("takes only a coin with the same assets: the covenant carries them over", () => {
    const asset = (id: string, amount: number) => [{ assetId: id, amount: BigInt(amount) }];
    const mine = old(100_000);
    const plain = fresh(100_000);
    const tagged = { ...fresh(100_000), assets: asset("aa", 1) };
    expect(renewalOf(contract(), mine, [mine, tagged, plain])).toEqual({
      kind: "renewed",
      coin: plain,
    });
    expect(renewalOf(contract(), mine, [mine, tagged])).toEqual({ kind: "none" });

    const mineTagged = { ...old(100_000), assets: asset("aa", 1) };
    const others = [plain, { ...fresh(100_000), assets: asset("aa", 2) }];
    expect(renewalOf(contract(), mineTagged, [mineTagged, ...others, tagged])).toEqual({
      kind: "renewed",
      coin: tagged,
    });
  });

  it("prefers the renewal of the exact value to a stranger's coin close to it", () => {
    const mine = old(100_000);
    const next = fresh(100_000);
    for (const value of [99_999, 99_800]) {
      expect(renewalOf(contract(), mine, [mine, fresh(value), next])).toEqual({
        kind: "renewed",
        coin: next,
      });
    }
  });

  it("does not prefer an exact value that another renewed coin needs", () => {
    const mine = old(100_000);
    const extra = old(100_100);
    const a = fresh(100_000);
    const b = fresh(99_850); // fits `mine` only, so the exact value is the extra coin's
    expect(renewalOf(contract(), mine, [mine, extra, a, b])).toEqual({ kind: "renewed", coin: b });
  });

  it("pairs many coins renewed together", () => {
    const olds = Array.from({ length: 40 }, (_, i) => old(100_000 + i * 150));
    const news = olds.map((o) => fresh(o.value));
    const coins = [...olds, ...news];
    expect(renewalOf(contract(), olds[0], coins)).toEqual({ kind: "renewed", coin: news[0] });
  });

  it("ignores coins of other commitments and scripts", () => {
    const mine = old(100_000);
    const other = { ...fresh(99_999), commitmentTxIds: ["bb".repeat(32)] };
    const elsewhere = { ...fresh(99_999), script: "5120" + "56".repeat(32) };
    const next = fresh(99_950);
    expect(renewalOf(contract(), mine, [mine, other, elsewhere, next])).toEqual({
      kind: "renewed",
      coin: next,
    });
  });
});

// No real `partialRefund` spend has run on mutinynet yet (pnpm e2e:happy / e2e:dispute add one and
// write the fixture with --write-fixtures), so these classify transactions assembled by the SDK:
// the same builder the apps use, which reveals the leaf in the input the way the operator's
// transaction does.
describe("classifySpend: partialRefund", () => {
  const P = PAYMENT_PARAMS;
  const TXID = "11".repeat(32);

  async function observed(where: "open" | "disputed", merchantShare: number) {
    const derived = await deriveContract(P, OPERATOR);
    const noIndexer = {
      getVtxos: async () => {
        throw new Error("offline");
      },
      getVirtualTxs: async () => {
        throw new Error("offline");
      },
    };
    const client = await offlineClient(OPERATOR, { indexer: noIndexer as never });
    const script = where === "open" ? derived.script : derived.disputeScript;
    const spend = buildSpend("partialRefund", {
      params: P,
      vtxo: {
        txid: TXID,
        vout: 1,
        value: P.amount,
        script,
        sourceTx: new Uint8Array([2, 0, 0, 0]),
      },
      at: where,
      split: { merchantShare },
    });
    const { arkTx, checkpoints } = await buildUnsignedTx(client, spend);
    const contract: WatchedContract = {
      params: P,
      openScript: derived.script,
      disputeScript: derived.disputeScript,
      leaves: derived.leaves,
    };
    const coin: WatchedCoin = {
      txid: TXID,
      vout: 1,
      value: P.amount,
      script,
      spentBy: checkpoints[0].id,
      arkTxId: arkTx.id,
    };
    return { contract, coin, psbt: base64.encode(arkTx.toPSBT()), derived };
  }

  for (const where of ["open", "disputed"] as const) {
    it(`tells a ${where} coin's partialRefund from the other functions by its leaf`, async () => {
      for (const share of [60_000, 0, P.amount - P.fee]) {
        const { contract, coin, psbt } = await observed(where, share);
        expect(classifySpend(contract, coin, { kind: "arkade-tx", psbt })).toBe("partialRefund");
      }
    });
  }

  it("reads what the buyer received: its leg, or zero when the split gives it nothing", async () => {
    const { contract, psbt } = await observed("open", 60_000);
    expect(buyerAmountOf(contract, psbt)).toBe(P.amount - P.fee - 60_000);
    const none = await observed("open", P.amount - P.fee);
    expect(buyerAmountOf(none.contract, none.psbt)).toBe(0);
    expect(buyerAmountOf(contract, "not a psbt")).toBeNull();
  });

  it("is unknown when the outputs do not have the partialRefund layout", async () => {
    const { contract, coin, psbt } = await observed("open", 60_000);
    // The same leaf under another payment's payees (e.g. a forged contract): layout fails.
    const other = { ...contract, params: { ...P, merchantScript: "5120" + "77".repeat(32) } };
    expect(classifySpend(other, coin, { kind: "arkade-tx", psbt })).toBe("unknown");
  });
});

// `release` changed leaf between contract versions (buyer + operator now): a payment is classified
// with ITS stored leaves, so both versions keep telling a release from a claim. No real release of
// the new version has run on mutinynet (pnpm e2e:happy does it), so these are assembled by the SDK.
describe("classifySpend: release on both contract versions", () => {
  const P = PAYMENT_PARAMS;
  const TXID = "22".repeat(32);

  async function observed(version: typeof CURRENT_VERSION, fn: "release" | "claim") {
    const derived = await deriveContract(P, OPERATOR, version);
    const noIndexer = {
      getVtxos: async () => {
        throw new Error("offline");
      },
      getVirtualTxs: async () => {
        throw new Error("offline");
      },
    };
    const client = await offlineClient(OPERATOR, { indexer: noIndexer as never });
    const spend = buildSpend(fn, {
      params: P,
      vtxo: {
        txid: TXID,
        vout: 0,
        value: P.amount,
        script: derived.script,
        sourceTx: new Uint8Array([2, 0, 0, 0]),
      },
    });
    const { arkTx, checkpoints } = await buildUnsignedTx(client, spend, version);
    const contract: WatchedContract = {
      params: P,
      openScript: derived.script,
      disputeScript: derived.disputeScript,
      leaves: derived.leaves,
    };
    const coin: WatchedCoin = {
      txid: TXID,
      vout: 0,
      value: P.amount,
      script: derived.script,
      spentBy: checkpoints[0].id,
      arkTxId: arkTx.id,
    };
    return { contract, coin, psbt: base64.encode(arkTx.toPSBT()), derived };
  }

  it("has a different release leaf per version, and the same claim leaf", async () => {
    const old = await deriveContract(P, OPERATOR, V1);
    const now = await deriveContract(P, OPERATOR, CURRENT_VERSION);
    expect(now.leaves.open.release).not.toBe(old.leaves.open.release);
    // `claim` embeds nothing of release: its leaf script is the same in both.
    expect(now.leaves.open.claim).toBe(old.leaves.open.claim);
  });

  for (const version of [V1, CURRENT_VERSION]) {
    it(`tells ${version.label}'s release from its claim by the leaf`, async () => {
      const release = await observed(version, "release");
      expect(
        classifySpend(release.contract, release.coin, { kind: "arkade-tx", psbt: release.psbt })
      ).toBe("release");
      const claim = await observed(version, "claim");
      expect(
        classifySpend(claim.contract, claim.coin, { kind: "arkade-tx", psbt: claim.psbt })
      ).toBe("claim");
    });
  }

  it("does not take a current-version release for a release of the first version's leaves", async () => {
    const release = await observed(CURRENT_VERSION, "release");
    const old = await deriveContract(P, OPERATOR, V1);
    const asOld = { ...release.contract, leaves: old.leaves };
    expect(classifySpend(asOld, release.coin, { kind: "arkade-tx", psbt: release.psbt })).toBe(
      "unknown"
    );
  });
});

describe("supportsPartialRefund", () => {
  it("is true only for stored leaves that have it in both contracts", async () => {
    const derived = await deriveContract(PAYMENT_PARAMS, OPERATOR);
    expect(supportsPartialRefund(JSON.stringify(derived.leaves))).toBe(true);
    const old = {
      open: Object.fromEntries(
        Object.entries(derived.leaves.open).filter(([k]) => k !== "partialRefund")
      ),
      disputed: derived.leaves.disputed,
    };
    expect(supportsPartialRefund(JSON.stringify(old))).toBe(false);
    expect(supportsPartialRefund(null)).toBe(false);
    expect(supportsPartialRefund("not json")).toBe(false);
  });
});
