import { beforeAll, describe, expect, it } from "vitest";
import {
  addCheckoutAttempt,
  checkoutStorageKey,
  readCheckoutKeys,
  recordPrivateKey,
  saveContractBackup,
  touchAttempt,
  type CheckoutStorage,
} from "@/lib/checkout-key";
import { codeHex, newReceiptCode, receiptKeyFromCode } from "@/lib/receipt-code";
import {
  contractBackup,
  decodeContractBackup,
  encodeContractBackup,
  restoreContract,
  type ContractBackup,
} from "./contract-backup";
import { deriveContract } from "./contract/derive";
import { OPERATOR, PAYMENT_PARAMS } from "./contract/fixtures";
import { buildSpend } from "./contract/spend";
import type { VerifiedPayment } from "./contract/verify";
import { CONTRACT_VERSIONS, CURRENT_VERSION } from "./contract/versions";

const ID = "pay_" + "ab".repeat(16);
const code = newReceiptCode();
const buyer = receiptKeyFromCode(code, ID);
const params = { ...PAYMENT_PARAMS, buyerPk: buyer.pubkey };
const view = { id: ID, reference: "order 42 ☕", nonce: "cd".repeat(32) };

let backup: ContractBackup;
beforeAll(async () => {
  const derived = await deriveContract(params, OPERATOR);
  const verified = {
    ok: true,
    params,
    address: derived.address,
    derived,
    version: CURRENT_VERSION,
    displayName: "Acme",
    feeBps: 100,
  } satisfies VerifiedPayment;
  backup = contractBackup(view, verified, { ...OPERATOR, dust: 330 });
});

function memoryStorage(): CheckoutStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

describe("encodeContractBackup", () => {
  it("is one line without spaces that survives a PDF's line breaks", () => {
    const text = encodeContractBackup(backup);
    expect(text).toMatch(/^agpay1\.[A-Za-z0-9_-]+$/);
    expect(decodeContractBackup(text)).toEqual(backup);
    expect(decodeContractBackup(` ${text.replace(/(.{80})/g, "$1\r\n")} `)).toEqual(backup);
  });

  it("carries no secret", () => {
    const text = JSON.stringify(backup);
    expect(text).not.toContain(codeHex(code));
    expect(text).not.toContain(buyer.privateKey);
  });

  it("is null for anything else", () => {
    for (const bad of ["", "agpay1.", "agpay1.e30", "agpay1.%%", "hello"]) {
      expect(decodeContractBackup(bad)).toBeNull();
    }
  });
});

describe("restoreContract", () => {
  it("gives, with no gateway, what a dispute needs", async () => {
    const restored = await restoreContract(backup);
    expect(restored.derived.address).toBe(backup.address);
    const spend = buildSpend("dispute", {
      params: restored.params,
      vtxo: { txid: "11".repeat(32), vout: 0, value: params.amount },
      disputeScript: restored.derived.disputeScript,
    });
    expect(spend.outputs).toEqual([
      { script: restored.derived.disputeScript, amount: params.amount },
    ]);
  });

  it("restores an older contract version with its own artifacts", async () => {
    const v1 = CONTRACT_VERSIONS.find((v) => v.label === "v1")!;
    const { address } = await deriveContract(params, OPERATOR, v1);
    const restored = await restoreContract({ ...backup, contractVersion: v1.id, address });
    expect(restored.version.id).toBe(v1.id);
  });

  it("refuses a damaged backup and an unknown version", async () => {
    const damaged = { ...backup, params: { ...backup.params, claimAt: 1 } };
    await expect(restoreContract(damaged)).rejects.toThrow(/damaged/);
    await expect(restoreContract({ ...backup, contractVersion: "00".repeat(32) })).rejects.toThrow(
      /version/
    );
  });
});

describe("saveContractBackup", () => {
  const attempt = {
    pubkey: buyer.pubkey,
    code: codeHex(code),
    kind: "code" as const,
    refundAddress: "tark1refund",
    registeredAt: 1_800_000_000,
  };

  it("keeps the contract with the key that registered it, once", () => {
    const storage = memoryStorage();
    addCheckoutAttempt(ID, attempt, storage);
    expect(saveContractBackup(ID, buyer.pubkey, backup, storage)).toBe(true);
    const [record] = readCheckoutKeys(ID, storage);
    expect(record).toEqual({ ...attempt, contract: backup });
    expect(recordPrivateKey(record, ID)).toBe(buyer.privateKey);
    // The page calls it after every verification: the same backup writes nothing.
    expect(saveContractBackup(ID, buyer.pubkey, { ...backup }, storage)).toBe(false);
  });

  it("writes nothing for a key this browser does not hold", () => {
    const storage = memoryStorage();
    addCheckoutAttempt(ID, attempt, storage);
    expect(saveContractBackup(ID, PAYMENT_PARAMS.buyerPk, backup, storage)).toBe(false);
    expect(readCheckoutKeys(ID, storage)[0].contract).toBeUndefined();
  });

  it("survives other writes, and a damaged one costs only itself", () => {
    const storage = memoryStorage();
    addCheckoutAttempt(ID, attempt, storage);
    saveContractBackup(ID, buyer.pubkey, backup, storage);
    touchAttempt(ID, buyer.pubkey, 1_800_000_100, storage);
    expect(readCheckoutKeys(ID, storage)[0].contract).toEqual(backup);
    storage.setItem(
      checkoutStorageKey(ID),
      JSON.stringify({ keys: [{ ...attempt, contract: { ...backup, nonce: 1 } }] })
    );
    expect(readCheckoutKeys(ID, storage)).toEqual([attempt]);
  });
});
