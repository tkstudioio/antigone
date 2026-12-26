import { ArkError, SingleKey, Transaction, type Arkade } from "@arkade-os/sdk";
import { base64, hex } from "@scure/base";
import { beforeAll, describe, expect, it } from "vitest";
import { deriveContract, offlineClient, type DerivedContract } from "./derive";
import { OPERATOR, PAYMENT_PARAMS } from "./fixtures";
import {
  CONTRACT_DUST,
  CoinBusyError,
  KEYLESS,
  TWO_PARTY,
  ReleaseMismatchError,
  ReleaseStaleCoinError,
  RenewFeeError,
  buildSpend,
  buildUnsignedTx,
  cosignInput0,
  cosignRelease,
  presignRelease,
  presignPartialRefund,
  cosignPartialRefund,
  sameOutputs,
  finalizeCosigned,
  isCoinSpent,
  isCoinBusyError,
  isDuplicateSpendError,
  readContractCoin,
  renewFeeOf,
  submitCosigned,
  submitArbitrate,
  submitDispute,
  submitRefund,
  submitRelease,
  submitUnsigned,
  type FunctionName,
  type SpendCoin,
} from "./spend";
import { CONTRACT_VERSIONS } from "./versions";

// The first contract version (contracts/archive/v1): `release` needs the merchant too. Payments
// registered on it keep working, so its two-party release stays tested.
const V1 = CONTRACT_VERSIONS.find((v) => v.label === "v1")!;

// PAYMENT_PARAMS: amount A = 100,000, fee F = 1,000, maxRenewFee 200 (funded band: V ≥ 99,200).
const P = PAYMENT_PARAMS;
const A = P.amount;
const F = P.fee;
const TXID = "11".repeat(32);

const coin = (value: number, script?: string): SpendCoin => ({
  txid: TXID,
  vout: 0,
  value,
  script,
});
const merchant = (amount: number) => ({ script: P.merchantScript, amount });
const fee = (amount: number) => ({ script: P.feeScript, amount });
const buyer = (amount: number) => ({ script: P.buyerRefundScript, amount });

describe("buildSpend: settlement (claim, release)", () => {
  for (const fn of ["claim", "release"] as const) {
    it(`${fn} of an exact coin pays [merchant A − F, fee F]`, () => {
      const spend = buildSpend(fn, { params: P, vtxo: coin(A) });
      expect(spend.fn).toBe(fn);
      expect(spend.at).toBe("open");
      expect(spend.outputs).toEqual([merchant(A - F), fee(F)]);
    });

    it(`${fn} with V = A + 1000 pays A − F, F and a 1000-sat surplus to the buyer`, () => {
      const spend = buildSpend(fn, { params: P, vtxo: coin(A + 1000) });
      expect(spend.outputs).toEqual([merchant(A - F), fee(F), buyer(1000)]);
    });
  }

  it("folds a surplus at or below dust into the merchant", () => {
    expect(buildSpend("claim", { params: P, vtxo: coin(A + CONTRACT_DUST) }).outputs).toEqual([
      merchant(A + CONTRACT_DUST - F),
      fee(F),
    ]);
    expect(buildSpend("claim", { params: P, vtxo: coin(A + 1) }).outputs).toEqual([
      merchant(A + 1 - F),
      fee(F),
    ]);
  });

  it("pays a surplus one sat above dust to the buyer", () => {
    expect(buildSpend("claim", { params: P, vtxo: coin(A + CONTRACT_DUST + 1) }).outputs).toEqual([
      merchant(A - F),
      fee(F),
      buyer(CONTRACT_DUST + 1),
    ]);
  });

  it("pays a coin short by renewal fees V − F to the merchant", () => {
    const V = A - 4 * P.maxRenewFee;
    expect(buildSpend("claim", { params: P, vtxo: coin(V) }).outputs).toEqual([
      merchant(V - F),
      fee(F),
    ]);
  });

  it("refuses a coin that is not funded", () => {
    const V = A - 4 * P.maxRenewFee - 1;
    expect(() => buildSpend("claim", { params: P, vtxo: coin(V) })).toThrow(/not funded/);
    expect(() => buildSpend("release", { params: P, vtxo: coin(V) })).toThrow(/not funded/);
  });

  it("refuses a coin at the disputed contract", () => {
    expect(() => buildSpend("claim", { params: P, vtxo: coin(A), at: "disputed" })).toThrow(
      /PaymentOpen/
    );
  });

  it("refuses a value that is not a positive integer", () => {
    for (const value of [0, -1, 1.5, Number.NaN]) {
      expect(() => buildSpend("claim", { params: P, vtxo: coin(value) })).toThrow(/value/);
    }
  });
});

describe("buildSpend: bounce", () => {
  it("returns a coin that is not funded whole to the buyer", () => {
    const V = A - 4 * P.maxRenewFee - 1;
    const spend = buildSpend("bounce", { params: P, vtxo: coin(V) });
    expect(spend.at).toBe("open");
    expect(spend.outputs).toEqual([buyer(V)]);
    expect(buildSpend("bounce", { params: P, vtxo: coin(500) }).outputs).toEqual([buyer(500)]);
  });

  it("refuses V ≥ A", () => {
    expect(() => buildSpend("bounce", { params: P, vtxo: coin(A) })).toThrow(/funded/);
    expect(() => buildSpend("bounce", { params: P, vtxo: coin(A + 5000) })).toThrow(/funded/);
  });

  it("refuses a coin short only by the renewal budget (funded)", () => {
    expect(() => buildSpend("bounce", { params: P, vtxo: coin(A - 4 * P.maxRenewFee) })).toThrow(
      /funded/
    );
  });
});

describe("buildSpend: refund", () => {
  it("returns the whole coin to the buyer, at either contract", () => {
    expect(buildSpend("refund", { params: P, vtxo: coin(A + 7) }).outputs).toEqual([buyer(A + 7)]);
    const disputed = buildSpend("refund", { params: P, vtxo: coin(A), at: "disputed" });
    expect(disputed.at).toBe("disputed");
    expect(disputed.outputs).toEqual([buyer(A)]);
  });
});

describe("buildSpend: dispute", () => {
  const disputeScript = "5120" + "ab".repeat(32);

  it("moves the whole coin to the disputed script", () => {
    const spend = buildSpend("dispute", { params: P, vtxo: coin(A + 500), disputeScript });
    expect(spend.at).toBe("open");
    expect(spend.outputs).toEqual([{ script: disputeScript, amount: A + 500 }]);
  });

  it("needs the disputed script", () => {
    expect(() => buildSpend("dispute", { params: P, vtxo: coin(A) })).toThrow(/disputeScript/);
  });

  it("refuses a coin that is not funded", () => {
    expect(() =>
      buildSpend("dispute", { params: P, vtxo: coin(A - 4 * P.maxRenewFee - 1), disputeScript })
    ).toThrow(/not funded/);
  });
});

describe("buildSpend: arbitrate", () => {
  const arbitrate = (value: number, merchantShare: number) =>
    buildSpend("arbitrate", { params: P, vtxo: coin(value), split: { merchantShare } });

  it("splits [merchant, buyer, fee]", () => {
    const spend = arbitrate(A, 60_000);
    expect(spend.at).toBe("disputed");
    expect(spend.merchantShare).toBe(60_000);
    expect(spend.outputs).toEqual([merchant(60_000), buyer(A - F - 60_000), fee(F)]);
  });

  it("omits a zero merchant leg: [buyer, fee]", () => {
    expect(arbitrate(A, 0).outputs).toEqual([buyer(A - F), fee(F)]);
  });

  it("omits a zero buyer leg: [merchant, fee]", () => {
    expect(arbitrate(A, A - F).outputs).toEqual([merchant(A - F), fee(F)]);
  });

  it("folds a surplus at or below dust into a merchant who gets everything", () => {
    const V = A + 100;
    expect(arbitrate(V, V - F).outputs).toEqual([merchant(V - F), fee(F)]);
  });

  it("keeps a surplus above dust for the buyer", () => {
    const V = A + 1000;
    expect(() => arbitrate(V, V - F)).toThrow(/merchant share/);
    expect(arbitrate(V, A - F).outputs).toEqual([merchant(A - F), buyer(1000), fee(F)]);
  });

  it("refuses dust and negative legs", () => {
    expect(() => arbitrate(A, CONTRACT_DUST)).toThrow(/dust/);
    expect(() => arbitrate(A, A - F - CONTRACT_DUST)).toThrow(/dust/);
    expect(() => arbitrate(A, -1)).toThrow(/share/);
    expect(() => arbitrate(A, A - F + 1)).toThrow(/share/);
    expect(() => arbitrate(A, 1.5)).toThrow(/share/);
  });

  it("needs the split", () => {
    expect(() => buildSpend("arbitrate", { params: P, vtxo: coin(A) })).toThrow(/split/);
  });

  it("refuses a coin worth only the fee: both legs 0 would give [fee], not 4 outputs", () => {
    expect(() => arbitrate(F, 0)).toThrow(/no share/);
  });
});

describe("buildSpend: partialRefund", () => {
  const partial = (value: number, merchantShare: number, at: "open" | "disputed" = "open") =>
    buildSpend("partialRefund", { params: P, vtxo: coin(value), at, split: { merchantShare } });

  it("splits [merchant, buyer, fee] on the open contract and on the disputed one", () => {
    for (const at of ["open", "disputed"] as const) {
      const spend = partial(A, 60_000, at);
      expect(spend.fn).toBe("partialRefund");
      expect(spend.at).toBe(at);
      expect(spend.merchantShare).toBe(60_000);
      expect(spend.outputs).toEqual([merchant(60_000), buyer(A - F - 60_000), fee(F)]);
    }
  });

  it("omits a zero leg: [buyer, fee] and [merchant, fee]", () => {
    expect(partial(A, 0).outputs).toEqual([buyer(A - F), fee(F)]);
    expect(partial(A, A - F).outputs).toEqual([merchant(A - F), fee(F)]);
  });

  it("returns an overpayment's surplus to the buyer, never to the merchant above amount − fee", () => {
    const V = A + 1000;
    expect(partial(V, A - F).outputs).toEqual([merchant(A - F), buyer(1000), fee(F)]);
    expect(() => partial(V, V - F)).toThrow(/merchant share/);
    // A surplus at or below dust folds into a merchant who gets everything.
    expect(partial(A + 100, A + 100 - F).outputs).toEqual([merchant(A + 100 - F), fee(F)]);
  });

  it("refuses what the script refuses: dust legs, negative or fractional shares, only the fee", () => {
    expect(() => partial(A, CONTRACT_DUST)).toThrow(/dust/);
    expect(() => partial(A, A - F - CONTRACT_DUST)).toThrow(/dust/);
    expect(() => partial(A, -1)).toThrow(/share/);
    expect(() => partial(A, A - F + 1)).toThrow(/share/);
    expect(() => partial(A, 1.5)).toThrow(/share/);
    expect(() => partial(F, 0)).toThrow(/no share/);
    expect(() => buildSpend("partialRefund", { params: P, vtxo: coin(A) })).toThrow(/split/);
  });

  it("is a two-party spend: not keyless, and not a kind of arbitrate", () => {
    expect(KEYLESS).not.toContain("partialRefund");
    expect(TWO_PARTY).toContain("partialRefund");
  });

  it("sameOutputs compares scripts and amounts in order", () => {
    const a = partial(A, 60_000).outputs;
    expect(sameOutputs(a, partial(A, 60_000).outputs)).toBe(true);
    expect(sameOutputs(a, partial(A, 61_000).outputs)).toBe(false);
    expect(sameOutputs(a, a.slice(0, 2))).toBe(false);
  });
});

describe("buildSpend: fallback", () => {
  it("pays [buyer V − F, fee F] from the disputed contract", () => {
    const spend = buildSpend("fallback", { params: P, vtxo: coin(A + 3) });
    expect(spend.at).toBe("disputed");
    expect(spend.outputs).toEqual([buyer(A + 3 - F), fee(F)]);
  });

  it("refuses a buyer output below dust", () => {
    expect(() => buildSpend("fallback", { params: P, vtxo: coin(F + CONTRACT_DUST - 1) })).toThrow(
      /dust/
    );
    expect(buildSpend("fallback", { params: P, vtxo: coin(F + CONTRACT_DUST) }).outputs).toEqual([
      buyer(CONTRACT_DUST),
      fee(F),
    ]);
  });
});

describe("buildSpend: renew", () => {
  const script = "5120" + "cd".repeat(32);

  it("has one output with the same script and value, at most maxRenewFee lower", () => {
    const spend = buildSpend("renew", { params: P, vtxo: coin(A, script) });
    expect(spend.at).toBe("open");
    expect(spend.outputs).toEqual([{ script, amount: A }]);
    expect(spend.minRenewedValue).toBe(A - P.maxRenewFee);
    expect(buildSpend("renew", { params: P, vtxo: coin(A, script), at: "disputed" }).at).toBe(
      "disputed"
    );
  });

  it("needs the coin's script", () => {
    expect(() => buildSpend("renew", { params: P, vtxo: coin(A) })).toThrow(/script/);
  });
});

describe("error classifiers", () => {
  it("recognizes a coin already spent or gone", () => {
    expect(isDuplicateSpendError(new ArkError(9, "vtxo already spent", "VTXO_ALREADY_SPENT"))).toBe(
      true
    );
    expect(isDuplicateSpendError(new Error("VTXO_NOT_FOUND: vtxo abc:0 not found"))).toBe(true);
    expect(isDuplicateSpendError(new Error("input abc:0 is already spent"))).toBe(true);
    // What mutinynet answered to the same claim submitted twice (Task 2.9 live check).
    expect(
      isDuplicateSpendError(
        new ArkError(
          1,
          "INVALID_ARK_PSBT (1): duplicated offchain tx 3255542abb2157cc0b5851f6ff8834447ebcbef0e0d064c03c82a16abf1645b0",
          "INVALID_ARK_PSBT"
        )
      )
    ).toBe(true);
    expect(
      isDuplicateSpendError(new ArkError(1, "INVALID_ARK_PSBT (1): bad", "INVALID_ARK_PSBT"))
    ).toBe(false);
    expect(isDuplicateSpendError(new Error("OP_NUMEQUALVERIFY failed"))).toBe(false);
    expect(isDuplicateSpendError("nope")).toBe(false);
  });

  it("reads the fee the operator charges a renewal", () => {
    const sdk = new Error(
      "renewProgramContractOutputs: the server charges 2 sats, which a covenant renewal cannot pay"
    );
    expect(renewFeeOf(sdk)).toBe(2);
    expect(renewFeeOf(new Error("fee cap"))).toBeNull();
    expect(new RenewFeeError(2).sats).toBe(2);
  });
});

// Assembly through the SDK, offline: a client fed the fixture operator, the coin's previous Arkade
// transaction given inline (`sourceTx`), so `.build()` needs no network. The SDK appends the
// Arkade Script extension output (OP_RETURN, value 0) and the P2A anchor (value 0).
// The browser reads a coin before signing anything over it: spent the way the watcher and the jobs
// count it (mutations-sync, mutations-spends), or past its expiry, is a plain message, never a
// spend the operator refuses.
describe("readContractCoin", () => {
  const derived = { script: "5120" + "aa".repeat(32), disputeScript: "5120" + "bb".repeat(32) };
  const outpoint = `${TXID}:0`;
  const clientWith = (extra: object) =>
    ({
      indexer: {
        getVtxos: async () => ({
          vtxos: [{ txid: TXID, vout: 0, value: A, script: derived.script, ...extra }],
        }),
      },
    }) as never;

  it("returns the coin and the contract it is at", async () => {
    const { coin: found, at } = await readContractCoin(clientWith({}), derived, outpoint);
    expect(found.value).toBe(A);
    expect(at).toBe("open");
  });

  it.each([
    { isSpent: true },
    { spentBy: "cd".repeat(32) },
    { arkTxId: "ef".repeat(32) },
    { settledBy: "12".repeat(32) },
    { isUnrolled: true },
  ])("refuses a spent coin (%o) as already spent", async (spent) => {
    expect(isCoinSpent(spent)).toBe(true);
    await expect(readContractCoin(clientWith(spent), derived, outpoint)).rejects.toThrow(
      "This coin is already spent"
    );
  });

  it("counts empty spend fields (the indexer's default) as unspent", () => {
    expect(isCoinSpent({ isSpent: false, spentBy: "", arkTxId: "", settledBy: "" })).toBe(false);
  });

  it.each([{ isSwept: true }, { expiresAt: new Date(Date.now() - 1000) }])(
    "refuses an expired coin (%o)",
    async (expired) => {
      await expect(readContractCoin(clientWith(expired), derived, outpoint)).rejects.toThrow(
        /expired/
      );
    }
  );
});

describe("buildUnsignedTx (SDK assembly)", () => {
  let client: Arkade;
  let derived: DerivedContract;
  const noIndexer = {
    getVtxos: async () => {
      throw new Error("offline");
    },
    getVirtualTxs: async () => {
      throw new Error("offline");
    },
  };

  beforeAll(async () => {
    derived = await deriveContract(P, OPERATOR);
    client = await offlineClient(OPERATOR, { indexer: noIndexer as never });
  });

  const at = (value: number, script: string): SpendCoin => ({
    txid: TXID,
    vout: 1,
    value,
    script,
    sourceTx: new Uint8Array([2, 0, 0, 0]),
  });

  function outputsOf(tx: Transaction) {
    return Array.from({ length: tx.outputsLength }, (_, i) => {
      const out = tx.getOutput(i);
      return { script: hex.encode(out.script!), amount: Number(out.amount) };
    });
  }

  const cases: { fn: FunctionName; value: number; extra?: object; disputed?: boolean }[] = [
    { fn: "claim", value: A },
    { fn: "claim", value: A + 1000 },
    { fn: "release", value: A },
    { fn: "bounce", value: 500 },
    { fn: "refund", value: A },
    { fn: "refund", value: A, disputed: true },
    { fn: "fallback", value: A, disputed: true },
    { fn: "arbitrate", value: A, extra: { split: { merchantShare: 60_000 } }, disputed: true },
    { fn: "arbitrate", value: A, extra: { split: { merchantShare: 0 } }, disputed: true },
    { fn: "partialRefund", value: A, extra: { split: { merchantShare: 60_000 } } },
    { fn: "partialRefund", value: A, extra: { split: { merchantShare: A - F } } },
    { fn: "partialRefund", value: A, extra: { split: { merchantShare: 60_000 } }, disputed: true },
    { fn: "partialRefund", value: A, extra: { split: { merchantShare: 0 } }, disputed: true },
  ];

  for (const { fn, value, extra, disputed } of cases) {
    it(`${fn}${disputed ? " (disputed)" : ""} of ${value}: payouts, then extension and anchor`, async () => {
      const script = disputed ? derived.disputeScript : derived.script;
      const spend = buildSpend(fn, {
        params: P,
        vtxo: at(value, script),
        at: disputed ? "disputed" : "open",
        ...extra,
      });
      const { arkTx, checkpoints } = await buildUnsignedTx(client, spend);
      const outputs = outputsOf(arkTx);
      expect(outputs).toHaveLength(spend.outputs.length + 2);
      expect(outputs.slice(0, spend.outputs.length)).toEqual(spend.outputs);
      expect(outputs[spend.outputs.length].script.startsWith("6a")).toBe(true);
      expect(outputs[spend.outputs.length].amount).toBe(0);
      expect(outputs[spend.outputs.length + 1]).toEqual({ script: "51024e73", amount: 0 });
      expect(arkTx.inputsLength).toBe(1);
      expect(checkpoints).toHaveLength(1);
    });
  }

  it("dispute pays the disputed contract derived from the same parameters", async () => {
    const spend = buildSpend("dispute", {
      params: P,
      vtxo: at(A, derived.script),
      disputeScript: derived.disputeScript,
    });
    const { arkTx } = await buildUnsignedTx(client, spend);
    expect(outputsOf(arkTx)[0]).toEqual({ script: derived.disputeScript, amount: A });
    expect(arkTx.outputsLength).toBe(3);
  });

  it("refuses a dispute to any other script", async () => {
    const spend = buildSpend("dispute", {
      params: P,
      vtxo: at(A, derived.script),
      disputeScript: derived.script,
    });
    await expect(buildUnsignedTx(client, spend)).rejects.toThrow(/disputed contract/);
  });

  it("refuses a coin that is not at the contract it names", async () => {
    const spend = buildSpend("claim", { params: P, vtxo: at(A, derived.disputeScript) });
    await expect(buildUnsignedTx(client, spend)).rejects.toThrow(/not at/);
  });

  it("refuses a coin whose script is not given (it could not be checked)", async () => {
    const bare = { ...at(A, derived.script), script: undefined };
    const spend = buildSpend("claim", { params: P, vtxo: bare });
    await expect(buildUnsignedTx(client, spend)).rejects.toThrow(/script/);
  });

  it("refuses renew (an intent, not an Arkade transaction)", async () => {
    const spend = buildSpend("renew", { params: P, vtxo: at(A, derived.script) });
    await expect(buildUnsignedTx(client, spend)).rejects.toThrow(/renew/);
  });

  // R-P2-8: the two-party release. Each party signs input 0 of the Arkade transaction, the
  // operator answers with its checkpoints, each party signs input 0 of every checkpoint.
  it("release (first contract version): merchant and buyer each sign input 0, then each checkpoint", async () => {
    const merchantKey = SingleKey.fromHex("01".repeat(32));
    const buyerKey = SingleKey.fromHex("02".repeat(32));
    const legacy = await deriveContract(P, OPERATOR, V1);
    const spend = buildSpend("release", { params: P, vtxo: at(A, legacy.script) });
    const { arkTx, checkpoints } = await buildUnsignedTx(client, spend, V1);
    const unsigned = base64.encode(arkTx.toPSBT());

    const byMerchant = await cosignInput0(unsigned, merchantKey);
    const byBoth = await cosignInput0(byMerchant, buyerKey);
    const signed = Transaction.fromPSBT(base64.decode(byBoth));
    expect(signed.getInput(0).tapScriptSig).toHaveLength(2);

    const calls: string[] = [];
    const provider = {
      async submitTx(tx: string, cps: string[]) {
        calls.push(`submit ${cps.length}`);
        expect(tx).toBe(byBoth);
        return { arkTxid: "ab".repeat(32), finalArkTx: tx, signedCheckpointTxs: cps };
      },
      async finalizeTx(txid: string, cps: string[]) {
        calls.push(`finalize ${txid.slice(0, 4)} ${cps.length}`);
        for (const cp of cps) {
          expect(Transaction.fromPSBT(base64.decode(cp)).getInput(0).tapScriptSig).toHaveLength(2);
        }
      },
    };
    const submitted = await submitCosigned(
      provider,
      byBoth,
      checkpoints.map((cp) => base64.encode(cp.toPSBT()))
    );
    expect(submitted.arkTxid).toBe("ab".repeat(32));
    let cps = submitted.checkpoints;
    for (const key of [merchantKey, buyerKey]) {
      cps = await Promise.all(cps.map((cp) => cosignInput0(cp, key)));
    }
    await finalizeCosigned(provider, submitted.arkTxid, cps);
    expect(calls).toEqual(["submit 1", "finalize abab 1"]);
  });

  // R-P2-32 (settled live on mutinynet in Task 2.10): each party signs the Arkade transaction AND
  // its checkpoints before submission, so the buyer signs once and leaves.
  describe("one-round release (first contract version, legacy)", () => {
    let legacy: DerivedContract;
    beforeAll(async () => {
      legacy = await deriveContract(P, OPERATOR, V1);
    });

    const merchantKey = SingleKey.fromHex("01".repeat(32)); // PAYMENT_PARAMS.merchantPk
    const buyerKey = SingleKey.fromHex("02".repeat(32)); // PAYMENT_PARAMS.buyerPk
    const xOnly = (key: string) => key.slice(2);

    const sigKeys = (psbt: string) =>
      (Transaction.fromPSBT(base64.decode(psbt)).getInput(0).tapScriptSig ?? []).map(([k]) =>
        hex.encode(k.pubKey)
      );

    /** A fake operator that keeps nothing the clients signed (the worst case for merging). */
    function operator(unsignedCheckpoints: string[]) {
      const calls: { submit?: { tx: string; cps: string[] }; finalize?: string[] } = {};
      return {
        calls,
        async submitTx(tx: string, cps: string[]) {
          calls.submit = { tx, cps };
          return {
            arkTxid: "cd".repeat(32),
            finalArkTx: tx,
            signedCheckpointTxs: unsignedCheckpoints,
          };
        },
        async finalizeTx(_txid: string, cps: string[]) {
          calls.finalize = cps;
        },
      };
    }

    it("presignRelease: the buyer signs input 0 of the transaction and of every checkpoint", async () => {
      const spend = buildSpend("release", { params: P, vtxo: at(A, legacy.script) });
      const signed = await presignRelease(client, spend, buyerKey, V1);
      expect(sigKeys(signed.psbt)).toEqual([xOnly(P.buyerPk)]);
      expect(signed.checkpoints.length).toBeGreaterThan(0);
      for (const cp of signed.checkpoints) expect(sigKeys(cp)).toEqual([xOnly(P.buyerPk)]);
    });

    it("cosignRelease: submits both signatures and finalizes with both, merged back", async () => {
      const spend = buildSpend("release", { params: P, vtxo: at(A, legacy.script) });
      const buyer = await presignRelease(client, spend, buyerKey, V1);
      const { checkpoints } = await buildUnsignedTx(client, spend, V1);
      const op = operator(checkpoints.map((cp) => base64.encode(cp.toPSBT())));

      const result = await cosignRelease(client, spend, buyer, merchantKey, P.buyerPk, {
        provider: op,
        artifacts: V1,
      });
      expect(result.arkTxid).toBe("cd".repeat(32));
      const both = [xOnly(P.merchantPk), xOnly(P.buyerPk)].sort();
      expect(sigKeys(op.calls.submit!.tx).sort()).toEqual(both);
      for (const cp of op.calls.submit!.cps) expect(sigKeys(cp).sort()).toEqual(both);
      for (const cp of op.calls.finalize!) expect(sigKeys(cp).sort()).toEqual(both);
    });

    it("cosignRelease: refuses a buyer transaction that is not the release this browser builds", async () => {
      // The buyer's (or a server's) PSBT spends the same coin with other outputs.
      const theirs = buildSpend("release", { params: P, vtxo: at(A + 5_000, legacy.script) });
      const buyer = await presignRelease(client, theirs, buyerKey, V1);
      const ours = buildSpend("release", { params: P, vtxo: at(A, legacy.script) });
      const op = operator([]);
      await expect(
        cosignRelease(client, ours, buyer, merchantKey, P.buyerPk, { provider: op, artifacts: V1 })
      ).rejects.toBeInstanceOf(ReleaseMismatchError);
      expect(op.calls.submit).toBeUndefined();
    });

    it("cosignRelease: says the buyer must sign again when the coin changed (a renewal)", async () => {
      // The buyer signed over the coin before a renewal; this browser builds over the renewed one.
      const old = { ...at(A, legacy.script), txid: "ee".repeat(32) };
      const buyer = await presignRelease(
        client,
        buildSpend("release", { params: P, vtxo: old }),
        buyerKey,
        V1
      );
      const ours = buildSpend("release", { params: P, vtxo: at(A, legacy.script) });
      const op = operator([]);
      const attempt = cosignRelease(client, ours, buyer, merchantKey, P.buyerPk, {
        provider: op,
        artifacts: V1,
      });
      await expect(attempt).rejects.toBeInstanceOf(ReleaseStaleCoinError);
      await expect(attempt).rejects.toThrow(/coin changed since the buyer signed/);
      expect(op.calls.submit).toBeUndefined();
    });

    it("cosignRelease: refuses checkpoints that are not this release's", async () => {
      const spend = buildSpend("release", { params: P, vtxo: at(A, legacy.script) });
      const buyer = await presignRelease(client, spend, buyerKey, V1);
      const other = await presignRelease(
        client,
        buildSpend("release", { params: P, vtxo: { ...at(A, legacy.script), vout: 7 } }),
        buyerKey,
        V1
      );
      const op = operator([]);
      await expect(
        cosignRelease(
          client,
          spend,
          { psbt: buyer.psbt, checkpoints: other.checkpoints },
          merchantKey,
          P.buyerPk,
          { provider: op, artifacts: V1 }
        )
      ).rejects.toThrow(/checkpoint/);
      expect(op.calls.submit).toBeUndefined();
    });

    it("cosignRelease: refuses a release the buyer did not sign", async () => {
      const spend = buildSpend("release", { params: P, vtxo: at(A, legacy.script) });
      const { arkTx, checkpoints } = await buildUnsignedTx(client, spend, V1);
      const unsigned = {
        psbt: base64.encode(arkTx.toPSBT()),
        checkpoints: checkpoints.map((cp) => base64.encode(cp.toPSBT())),
      };
      const op = operator([]);
      await expect(
        cosignRelease(client, spend, unsigned, merchantKey, P.buyerPk, {
          provider: op,
          artifacts: V1,
        })
      ).rejects.toThrow(/buyer's signature/);
      // Signed by the merchant key instead of the buyer's: still not the buyer's signature.
      const byMerchant = await presignRelease(client, spend, merchantKey, V1);
      await expect(
        cosignRelease(client, spend, byMerchant, merchantKey, P.buyerPk, {
          provider: op,
          artifacts: V1,
        })
      ).rejects.toThrow(/buyer's signature/);
      expect(op.calls.submit).toBeUndefined();
    });
  });
});

// The merchant decides the split and signs first; the buyer rebuilds it, checks the merchant's PSBTs
// are exactly its own build, signs its own and submits (the mirror of the one-round release).
describe("one-round partial refund", () => {
  let client: Arkade;
  let derived: DerivedContract;
  const merchantKey = SingleKey.fromHex("01".repeat(32)); // PAYMENT_PARAMS.merchantPk
  const buyerKey = SingleKey.fromHex("02".repeat(32)); // PAYMENT_PARAMS.buyerPk
  const xOnly = (key: string) => key.slice(2);
  const noIndexer = {
    getVtxos: async () => {
      throw new Error("offline");
    },
    getVirtualTxs: async () => {
      throw new Error("offline");
    },
  };

  beforeAll(async () => {
    derived = await deriveContract(P, OPERATOR);
    client = await offlineClient(OPERATOR, { indexer: noIndexer as never });
  });

  const at = (value: number, script: string, txid = TXID): SpendCoin => ({
    txid,
    vout: 1,
    value,
    script,
    sourceTx: new Uint8Array([2, 0, 0, 0]),
  });
  const partialOf = (vtxo: SpendCoin, merchantShare: number, where: "open" | "disputed" = "open") =>
    buildSpend("partialRefund", { params: P, vtxo, at: where, split: { merchantShare } });
  const sigKeys = (psbt: string) =>
    (Transaction.fromPSBT(base64.decode(psbt)).getInput(0).tapScriptSig ?? []).map(([k]) =>
      hex.encode(k.pubKey)
    );
  function operator(unsignedCheckpoints: string[]) {
    const calls: { submit?: { tx: string; cps: string[] }; finalize?: string[] } = {};
    return {
      calls,
      async submitTx(tx: string, cps: string[]) {
        calls.submit = { tx, cps };
        return {
          arkTxid: "cd".repeat(32),
          finalArkTx: tx,
          signedCheckpointTxs: unsignedCheckpoints,
        };
      },
      async finalizeTx(_txid: string, cps: string[]) {
        calls.finalize = cps;
      },
    };
  }

  for (const where of ["open", "disputed"] as const) {
    const script = () => (where === "open" ? derived.script : derived.disputeScript);

    it(`presignPartialRefund (${where}): the merchant signs input 0 of the transaction and every checkpoint`, async () => {
      const spend = partialOf(at(A, script()), 60_000, where);
      const signed = await presignPartialRefund(client, spend, merchantKey);
      expect(sigKeys(signed.psbt)).toEqual([xOnly(P.merchantPk)]);
      expect(signed.checkpoints.length).toBeGreaterThan(0);
      for (const cp of signed.checkpoints) expect(sigKeys(cp)).toEqual([xOnly(P.merchantPk)]);
    });

    it(`cosignPartialRefund (${where}): the buyer submits both signatures and finalizes with both`, async () => {
      const spend = partialOf(at(A, script()), 60_000, where);
      const merchantHalf = await presignPartialRefund(client, spend, merchantKey);
      const { checkpoints } = await buildUnsignedTx(client, spend);
      const op = operator(checkpoints.map((cp) => base64.encode(cp.toPSBT())));
      const result = await cosignPartialRefund(
        client,
        spend,
        merchantHalf,
        buyerKey,
        P.merchantPk,
        { provider: op }
      );
      expect(result.arkTxid).toBe("cd".repeat(32));
      const both = [xOnly(P.merchantPk), xOnly(P.buyerPk)].sort();
      expect(sigKeys(op.calls.submit!.tx).sort()).toEqual(both);
      for (const cp of op.calls.submit!.cps) expect(sigKeys(cp).sort()).toEqual(both);
      for (const cp of op.calls.finalize!) expect(sigKeys(cp).sort()).toEqual(both);
    });
  }

  it("the buyer refuses a merchant transaction with another split than the one it builds", async () => {
    // The merchant (or a server) signed a split that keeps more for the merchant.
    const theirs = partialOf(at(A, derived.script), 90_000);
    const merchantHalf = await presignPartialRefund(client, theirs, merchantKey);
    const ours = partialOf(at(A, derived.script), 60_000);
    const op = operator([]);
    const attempt = cosignPartialRefund(client, ours, merchantHalf, buyerKey, P.merchantPk, {
      provider: op,
    });
    await expect(attempt).rejects.toBeInstanceOf(ReleaseMismatchError);
    await expect(attempt).rejects.not.toBeInstanceOf(ReleaseStaleCoinError);
    await expect(attempt).rejects.toThrow(/merchant signed another transaction/);
    expect(op.calls.submit).toBeUndefined();
  });

  it("says the merchant must sign again when the coin changed (a renewal)", async () => {
    const old = at(A, derived.script, "ee".repeat(32));
    const merchantHalf = await presignPartialRefund(client, partialOf(old, 60_000), merchantKey);
    const op = operator([]);
    const attempt = cosignPartialRefund(
      client,
      partialOf(at(A, derived.script), 60_000),
      merchantHalf,
      buyerKey,
      P.merchantPk,
      { provider: op }
    );
    await expect(attempt).rejects.toBeInstanceOf(ReleaseStaleCoinError);
    await expect(attempt).rejects.toThrow(/coin changed since the merchant signed/);
    expect(op.calls.submit).toBeUndefined();
  });

  it("refuses a half the merchant did not sign (unsigned, or signed by the buyer's own key)", async () => {
    const spend = partialOf(at(A, derived.script), 60_000);
    const { arkTx, checkpoints } = await buildUnsignedTx(client, spend);
    const unsigned = {
      psbt: base64.encode(arkTx.toPSBT()),
      checkpoints: checkpoints.map((cp) => base64.encode(cp.toPSBT())),
    };
    const op = operator([]);
    await expect(
      cosignPartialRefund(client, spend, unsigned, buyerKey, P.merchantPk, { provider: op })
    ).rejects.toThrow(/merchant's signature/);
    const byBuyer = await presignPartialRefund(client, spend, buyerKey);
    await expect(
      cosignPartialRefund(client, spend, byBuyer, buyerKey, P.merchantPk, { provider: op })
    ).rejects.toThrow(/merchant's signature/);
    expect(op.calls.submit).toBeUndefined();
  });

  it("each helper refuses the other function's spend", async () => {
    const release = buildSpend("release", { params: P, vtxo: at(A, derived.script) });
    const partial = partialOf(at(A, derived.script), 60_000);
    await expect(presignPartialRefund(client, release, merchantKey)).rejects.toThrow(
      /not a partialRefund/
    );
    await expect(presignRelease(client, partial, buyerKey)).rejects.toThrow(/not a release/);
    const half = await presignPartialRefund(client, partial, merchantKey);
    await expect(
      cosignRelease(client, partial, half, merchantKey, P.buyerPk, { provider: operator([]) })
    ).rejects.toThrow(/not a release/);
  });
});

// `release` of the current contract version needs the buyer and the operator only: the buyer's
// signature alone completes the user side of the leaf, so `.send()` (one user key) can submit it.
describe("release of the current contract version (buyer + operator)", () => {
  let client: Arkade;
  const buyerKey = SingleKey.fromHex("02".repeat(32)); // PAYMENT_PARAMS.buyerPk
  const noIndexer = {
    getVtxos: async () => {
      throw new Error("offline");
    },
    getVirtualTxs: async () => {
      throw new Error("offline");
    },
  };
  const xOnly = (key: string) => key.slice(2);

  beforeAll(async () => {
    client = await offlineClient(OPERATOR, { indexer: noIndexer as never });
  });

  it("the leaf names the buyer and not the merchant; the first version's names both", async () => {
    const now = await deriveContract(P, OPERATOR);
    const old = await deriveContract(P, OPERATOR, V1);
    expect(now.leaves.open.release).toContain(xOnly(P.buyerPk));
    expect(now.leaves.open.release).not.toContain(xOnly(P.merchantPk));
    expect(old.leaves.open.release).toContain(xOnly(P.buyerPk));
    expect(old.leaves.open.release).toContain(xOnly(P.merchantPk));
  });

  it("the buyer's signature alone is the whole user side of the spend", async () => {
    const derived = await deriveContract(P, OPERATOR);
    const spend = buildSpend("release", {
      params: P,
      vtxo: {
        txid: TXID,
        vout: 1,
        value: A,
        script: derived.script,
        sourceTx: new Uint8Array([2, 0, 0, 0]),
      },
    });
    const { arkTx } = await buildUnsignedTx(client, spend);
    const signed = Transaction.fromPSBT(
      base64.decode(await cosignInput0(base64.encode(arkTx.toPSBT()), buyerKey))
    );
    const keys = (signed.getInput(0).tapScriptSig ?? []).map(([k]) => hex.encode(k.pubKey));
    expect(keys).toEqual([xOnly(P.buyerPk)]);
  });

  it("buildSpend pays the same outputs as claim, for both versions' coins", () => {
    for (const value of [A, A + 1000, A - 500]) {
      expect(buildSpend("release", { params: P, vtxo: coin(value) }).outputs).toEqual(
        buildSpend("claim", { params: P, vtxo: coin(value) }).outputs
      );
    }
  });
});

describe("submitRelease guards", () => {
  const client = {} as Arkade; // no identity: refused before any network call

  it("refuses another function", async () => {
    const spend = buildSpend("claim", { params: P, vtxo: coin(A) });
    await expect(submitRelease(client, spend)).rejects.toThrow(/not a release/);
  });

  it("needs the buyer's key", async () => {
    const spend = buildSpend("release", { params: P, vtxo: coin(A) });
    await expect(submitRelease(client, spend)).rejects.toThrow(/needs the buyer's key/);
  });
});

describe("submitDispute guards", () => {
  const disputeScript = "5120" + "ab".repeat(32);
  const client = {} as Arkade; // no identity: refused before any network call

  it("refuses another function", async () => {
    const spend = buildSpend("refund", { params: P, vtxo: coin(A) });
    await expect(submitDispute(client, spend)).rejects.toThrow(/not a dispute/);
  });

  it("needs the buyer's key", async () => {
    const spend = buildSpend("dispute", { params: P, vtxo: coin(A), disputeScript });
    await expect(submitDispute(client, spend)).rejects.toThrow(/needs the buyer's key/);
  });
});

describe("submitArbitrate guards", () => {
  const client = {} as Arkade; // no identity: refused before any network call

  it("refuses another function", async () => {
    const spend = buildSpend("refund", { params: P, vtxo: coin(A) });
    await expect(submitArbitrate(client, spend)).rejects.toThrow(/not an arbitrate/);
  });

  it("needs the arbiter's key", async () => {
    const spend = buildSpend("arbitrate", {
      params: P,
      vtxo: coin(A),
      split: { merchantShare: 60_000 },
    });
    await expect(submitArbitrate(client, spend)).rejects.toThrow(/needs the arbiter's key/);
  });
});

describe("a coin registered in a renewal", () => {
  const registered = new ArkError(7, "vtxo already registered", "VTXO_ALREADY_REGISTERED");
  let derived: DerivedContract;
  beforeAll(async () => {
    derived = await deriveContract(P, OPERATOR);
  });

  /** A client whose operator refuses every submission with `error` (key: the signer's seed). */
  const refusing = async (error: Error, key?: number): Promise<Arkade> => {
    const offline = async () => {
      throw new Error("offline");
    };
    const client = await offlineClient(OPERATOR, {
      indexer: { getVtxos: offline, getVirtualTxs: offline } as never,
    });
    const identity = key ? SingleKey.fromPrivateKey(new Uint8Array(32).fill(key)) : undefined;
    return Object.assign(client, {
      identity,
      userKey: await identity?.xOnlyPublicKey(),
      arkProvider: {
        ...client.arkProvider,
        submitTx: async () => {
          throw error;
        },
        finalizeTx: async () => {},
      },
    });
  };
  const at = (script: string): SpendCoin => ({
    ...coin(A, script),
    sourceTx: new Uint8Array([2, 0, 0, 0]),
  });

  it("is busy, not spent", () => {
    expect(isCoinBusyError(registered)).toBe(true);
    expect(isDuplicateSpendError(registered)).toBe(false);
    expect(isCoinBusyError(new Error("vtxo aa:0 already registered"))).toBe(true);
    // A second registration of a held coin, and the asset parser's own "duplicated input".
    expect(isCoinBusyError(new ArkError(0, "duplicated input: aa:0", "INTERNAL_ERROR"))).toBe(true);
    expect(isCoinBusyError(new Error("duplicated input vin 1"))).toBe(false);
    expect(isCoinBusyError(new Error("vtxo already spent"))).toBe(false);
    expect(isCoinBusyError("nope")).toBe(false);
  });

  it("fails a claim, a release and a dispute instead of calling them done", async () => {
    const open = at(derived.script);
    const claim = buildSpend("claim", { params: P, vtxo: open });
    await expect(submitUnsigned(claim, { client: await refusing(registered) })).rejects.toThrow(
      CoinBusyError
    );
    const buyerClient = await refusing(registered, 2);
    const release = buildSpend("release", { params: P, vtxo: open });
    await expect(submitRelease(buyerClient, release)).rejects.toThrow(CoinBusyError);
    const dispute = buildSpend("dispute", {
      params: P,
      vtxo: open,
      disputeScript: derived.disputeScript,
    });
    await expect(submitDispute(buyerClient, dispute)).rejects.toThrow(CoinBusyError);
  });

  it("is not renewed either: a refused registration is no duplicate", async () => {
    // The SDK's own renewal up to the operator, which answers what it documents for a held coin.
    const client = await refusing(registered);
    const calls: string[] = [];
    const method = (name: string, result?: Error) => async () => {
      calls.push(name);
      if (result) throw result;
    };
    Object.assign(client.arkProvider, {
      getInfo: async () => ({ fees: { intentFee: {} } }),
      getEventStream: async function* () {},
      registerIntent: method("register", new ArkError(0, "duplicated input", "INTERNAL_ERROR")),
      deleteIntent: method("delete"),
      confirmRegistration: method("confirm"),
      submitTreeNonces: method("nonces"),
      submitTreeSignatures: method("signatures"),
      submitSignedForfeitTxs: method("forfeits"),
    });
    const vtxo = {
      ...at(derived.script),
      createdAt: new Date(),
      status: { confirmed: true },
      prevTx: new Uint8Array([2, 0, 0, 0]), // spares the SDK the indexer
    } as SpendCoin;
    const renew = buildSpend("renew", { params: P, vtxo });
    await expect(submitUnsigned(renew, { client })).rejects.toThrow(CoinBusyError);
    expect(calls).toEqual(["register", "delete"]);
  });

  it("says so for a refund and for both halves of a two-party spend", async () => {
    const vtxo = at(derived.script);
    await expect(
      submitRefund(await refusing(registered, 1), buildSpend("refund", { params: P, vtxo }))
    ).rejects.toThrow(CoinBusyError);
    const client = await refusing(registered);
    const [merchantKey, buyerKey] = [1, 2].map((n) =>
      SingleKey.fromPrivateKey(new Uint8Array(32).fill(n))
    );
    const partial = buildSpend("partialRefund", {
      params: P,
      vtxo,
      split: { merchantShare: 60_000 },
    });
    const offer = await presignPartialRefund(client, partial, merchantKey);
    await expect(
      cosignPartialRefund(client, partial, offer, buyerKey, P.merchantPk)
    ).rejects.toThrow(CoinBusyError);
    const v1 = await deriveContract(P, OPERATOR, V1);
    const release = buildSpend("release", { params: P, vtxo: at(v1.script) });
    const signed = await presignRelease(client, release, buyerKey, V1);
    await expect(
      cosignRelease(client, release, signed, merchantKey, P.buyerPk, { artifacts: V1 })
    ).rejects.toThrow(CoinBusyError);
  });

  it("still reports a spent coin as a duplicate", async () => {
    const spent = new ArkError(9, "vtxo already spent", "VTXO_ALREADY_SPENT");
    const claim = buildSpend("claim", { params: P, vtxo: at(derived.script) });
    expect(await submitUnsigned(claim, { client: await refusing(spent) })).toMatchObject({
      kind: "duplicate",
    });
  });
});
