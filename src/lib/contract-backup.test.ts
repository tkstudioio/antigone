import { beforeAll, describe, expect, it } from "vitest";
import {
  addCheckoutAttempt,
  checkoutStorageKey,
  readCheckoutKeys,
  recordPrivateKey,
  retryAction,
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
    expect(text).toMatch(/^agpay1[1-9A-HJ-NP-Za-km-z]+$/);
    expect(decodeContractBackup(text)).toEqual(backup);
    expect(decodeContractBackup(` ${text.replace(/(.{80})/g, "$1-\r\n")} `)).toEqual(backup);
  });

  it("carries no secret", () => {
    const text = JSON.stringify(backup);
    expect(text).not.toContain(codeHex(code));
    expect(text).not.toContain(buyer.privateKey);
  });

  it("catches a character lost or changed on the way", () => {
    const text = encodeContractBackup(backup);
    const swapped = text[40] === "a" ? "b" : "a";
    expect(decodeContractBackup(text.slice(0, 40) + text.slice(41))).toBeNull();
    expect(decodeContractBackup(text.slice(0, 40) + swapped + text.slice(41))).toBeNull();
  });

  it("is null for anything else", () => {
    for (const bad of ["", "agpay1", "agpay1e30", "agpay1%%", "hello"]) {
      expect(decodeContractBackup(bad)).toBeNull();
    }
  });
});

describe("restoreContract", () => {
  it("gives, with no gateway, what a dispute needs", async () => {
    const restored = await restoreContract(backup, buyer.pubkey);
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
    const restored = await restoreContract(
      { ...backup, contractVersion: v1.id, address },
      buyer.pubkey
    );
    expect(restored.version.id).toBe(v1.id);
  });

  it("refuses a damaged backup and an unknown version", async () => {
    const damaged = { ...backup, params: { ...backup.params, claimAt: 1 } };
    await expect(restoreContract(damaged, buyer.pubkey)).rejects.toThrow(/damaged/);
    await expect(
      restoreContract({ ...backup, contractVersion: "00".repeat(32) }, buyer.pubkey)
    ).rejects.toThrow(/version/);
  });
});

describe("restoreContract: whose contract it is", () => {
  it("refuses a sound contract that is another key's", async () => {
    await expect(restoreContract(backup, PAYMENT_PARAMS.merchantPk)).rejects.toThrow(
      /not for this receipt code/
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

  it("is never replaced by another contract for the same key, nor its time rewritten", () => {
    const storage = memoryStorage();
    addCheckoutAttempt(ID, attempt, storage);
    saveContractBackup(ID, buyer.pubkey, backup, storage);
    const second = { ...backup, address: "tark1second", nonce: "ef".repeat(32) };
    expect(saveContractBackup(ID, buyer.pubkey, second, storage)).toBe(false);
    expect(touchAttempt(ID, buyer.pubkey, attempt.registeredAt + 9_999, storage)).toBe(false);
    const records = readCheckoutKeys(ID, storage);
    expect(records).toEqual([{ ...attempt, contract: backup }]);
    // "No contract yet" from the gateway does not start it again.
    expect(retryAction({ contract: null }, records)).toBe("refuse");
    expect(retryAction({ contract: { buyerPubkey: buyer.pubkey } }, records)).toBe("refuse");
    expect(retryAction(null, records)).toBe("refuse");
  });

  it("drops a stored contract that is another key's", () => {
    const storage = memoryStorage();
    const foreign = { ...backup, params: { ...backup.params, buyerPk: PAYMENT_PARAMS.buyerPk } };
    storage.setItem(
      checkoutStorageKey(ID),
      JSON.stringify({ keys: [{ ...attempt, contract: foreign }] })
    );
    expect(readCheckoutKeys(ID, storage)).toEqual([attempt]);
  });

  it("writes nothing for a key this browser does not hold", () => {
    const storage = memoryStorage();
    addCheckoutAttempt(ID, attempt, storage);
    expect(saveContractBackup(ID, PAYMENT_PARAMS.buyerPk, backup, storage)).toBe(false);
    expect(readCheckoutKeys(ID, storage)[0].contract).toBeUndefined();
  });

  it("a damaged one costs only itself", () => {
    const storage = memoryStorage();
    addCheckoutAttempt(ID, attempt, storage);
    storage.setItem(
      checkoutStorageKey(ID),
      JSON.stringify({ keys: [{ ...attempt, contract: { ...backup, nonce: 1 } }] })
    );
    expect(readCheckoutKeys(ID, storage)).toEqual([attempt]);
  });
});
