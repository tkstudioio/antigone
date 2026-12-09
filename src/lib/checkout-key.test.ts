import { describe, expect, it } from "vitest";
import {
  forgetCheckoutPrivateKey,
  newBuyerKey,
  readCheckoutKey,
  receiptLink,
  writeCheckoutKey,
  type CheckoutStorage,
} from "@/lib/checkout-key";
import { derivePubkey } from "@/lib/utils";

const ID = "pay_" + "ab".repeat(16);

function memoryStorage(): CheckoutStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
}

describe("buyer checkout key", () => {
  it("generates a key whose pubkey is its own compressed public key", () => {
    const key = newBuyerKey();
    expect(key.privateKey).toMatch(/^[0-9a-f]{64}$/);
    expect(key.pubkey).toBe(derivePubkey(key.privateKey));
    expect(newBuyerKey().privateKey).not.toBe(key.privateKey);
  });

  it("stores the key under pay:<id> and restores it after a reload", () => {
    const storage = memoryStorage();
    const key = newBuyerKey();
    const record = { ...key, refundAddress: "tark1refund", registeredAt: 1_800_000_000 };
    expect(writeCheckoutKey(ID, record, storage)).toBe(true);
    expect([...storage.map.keys()]).toEqual([`pay:${ID}`]);
    expect(readCheckoutKey(ID, storage)).toEqual(record);
  });

  it("drops only the private key once the receipt link is saved", () => {
    const storage = memoryStorage();
    const key = newBuyerKey();
    writeCheckoutKey(ID, { ...key, refundAddress: "tark1refund", registeredAt: 1 }, storage);
    forgetCheckoutPrivateKey(ID, storage);
    expect(readCheckoutKey(ID, storage)).toEqual({
      pubkey: key.pubkey,
      refundAddress: "tark1refund",
      registeredAt: 1,
    });
    expect(storage.map.get(`pay:${ID}`)).not.toContain(key.privateKey);
  });

  it("ignores a record whose private key does not match its pubkey, or garbage", () => {
    const storage = memoryStorage();
    const key = newBuyerKey();
    const other = newBuyerKey();
    storage.setItem(
      `pay:${ID}`,
      JSON.stringify({ ...key, pubkey: other.pubkey, refundAddress: "x", registeredAt: 1 })
    );
    expect(readCheckoutKey(ID, storage)).toBeNull();
    storage.setItem(`pay:${ID}`, "{not json");
    expect(readCheckoutKey(ID, storage)).toBeNull();
    expect(readCheckoutKey(ID, null)).toBeNull();
  });

  it("builds the receipt link with the key in the fragment only", () => {
    const key = newBuyerKey();
    const link = receiptLink("https://pay.example", ID, key.privateKey);
    expect(link).toBe(`https://pay.example/receipt/${ID}#k=${key.privateKey}`);
    expect(new URL(link).search).toBe("");
  });
});
