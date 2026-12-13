import { describe, expect, it } from "vitest";
import {
  addCheckoutAttempt,
  findCheckoutKey,
  forgetCheckoutPrivateKey,
  isStorageWritable,
  MAX_CHECKOUT_ATTEMPTS,
  newBuyerKey,
  parseReceiptKey,
  readCheckoutKeys,
  recordPrivateKey,
  receiptLink,
  receiptUrl,
  pickReceiptKey,
  type CheckoutStorage,
} from "@/lib/checkout-key";
import { codeFromHex, codeHex, newReceiptCode, receiptKeyFromCode } from "@/lib/receipt-code";
import { derivePubkey } from "@/lib/utils";

const ID = "pay_" + "ab".repeat(16);

function memoryStorage(): CheckoutStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

const attempt = (refundAddress: string, registeredAt: number) => ({
  ...newBuyerKey(),
  refundAddress,
  registeredAt,
});

describe("buyer checkout key", () => {
  it("generates a key whose pubkey is its own compressed public key", () => {
    const key = newBuyerKey();
    expect(key.privateKey).toMatch(/^[0-9a-f]{64}$/);
    expect(key.pubkey).toBe(derivePubkey(key.privateKey));
    expect(newBuyerKey().privateKey).not.toBe(key.privateKey);
  });

  it("stores attempts under pay:<id> and restores them after a reload", () => {
    const storage = memoryStorage();
    const first = attempt("tark1refund", 1_800_000_000);
    expect(addCheckoutAttempt(ID, first, storage)).toBe(true);
    expect([...storage.map.keys()]).toEqual([`pay:${ID}`]);
    expect(readCheckoutKeys(ID, storage)).toEqual([first]);
  });

  // R-P2-23b: a retry must never rewrite what an earlier attempt sent with its key.
  it("keeps each attempt's own refund address and time: a retry cannot rewrite them", () => {
    const storage = memoryStorage();
    // Attempt 1 reached the server but its response was lost; attempt 2 (another key, another
    // address, 20 minutes later) got a 409.
    const first = attempt("tark1first", 1_800_000_000);
    const retry = attempt("tark1second", 1_800_001_200);
    addCheckoutAttempt(ID, first, storage);
    addCheckoutAttempt(ID, retry, storage);
    // The server's contract names the first key: its own attempt is found, unchanged.
    expect(findCheckoutKey(readCheckoutKeys(ID, storage), first.pubkey)).toEqual(first);
    expect(findCheckoutKey(readCheckoutKeys(ID, storage), retry.pubkey)).toEqual(retry);
    expect(findCheckoutKey(readCheckoutKeys(ID, storage), newBuyerKey().pubkey)).toBeNull();
  });

  it("keeps only the latest attempts", () => {
    const storage = memoryStorage();
    const all = Array.from({ length: MAX_CHECKOUT_ATTEMPTS + 2 }, (_, i) => attempt(`a${i}`, i));
    for (const record of all) addCheckoutAttempt(ID, record, storage);
    expect(readCheckoutKeys(ID, storage)).toEqual(all.slice(2));
  });

  it("keeps only the registered attempt, without its private key, once the link is saved", () => {
    const storage = memoryStorage();
    const stale = attempt("tark1stale", 1);
    const registered = attempt("tark1refund", 2);
    addCheckoutAttempt(ID, stale, storage);
    addCheckoutAttempt(ID, registered, storage);
    forgetCheckoutPrivateKey(ID, registered.pubkey, storage);
    expect(readCheckoutKeys(ID, storage)).toEqual([
      { pubkey: registered.pubkey, refundAddress: "tark1refund", registeredAt: 2 },
    ]);
    const raw = storage.map.get(`pay:${ID}`)!;
    expect(raw).not.toContain(registered.privateKey);
    expect(raw).not.toContain(stale.privateKey);
  });

  it("ignores an attempt whose private key does not match its pubkey, or garbage", () => {
    const storage = memoryStorage();
    const good = attempt("x", 1);
    const forged = { ...attempt("y", 2), pubkey: newBuyerKey().pubkey };
    storage.setItem(`pay:${ID}`, JSON.stringify({ keys: [good, forged] }));
    expect(readCheckoutKeys(ID, storage)).toEqual([good]);
    storage.setItem(`pay:${ID}`, "{not json");
    expect(readCheckoutKeys(ID, storage)).toEqual([]);
    expect(readCheckoutKeys(ID, null)).toEqual([]);
  });

  // R-P2-23g
  it("probes storage without leaving anything behind", () => {
    const storage = memoryStorage();
    expect(isStorageWritable(storage)).toBe(true);
    expect(storage.map.size).toBe(0);
    expect(isStorageWritable(null)).toBe(false);
  });

  it("builds the receipt URL with no fragment", () => {
    expect(receiptUrl("https://x/", "pay_1")).toBe("https://x/receipt/pay_1");
    expect(receiptUrl("https://x", "pay_1")).not.toContain("#");
  });

  it("builds the receipt link with the key in the fragment only", () => {
    const key = newBuyerKey();
    const link = receiptLink("https://pay.example", ID, key.privateKey);
    expect(link).toBe(`https://pay.example/receipt/${ID}#k=${key.privateKey}`);
    expect(new URL(link).search).toBe("");
  });

  it("reads the receipt key back from the link's fragment only", () => {
    const key = newBuyerKey();
    const link = new URL(receiptLink("https://pay.example", ID, key.privateKey));
    expect(parseReceiptKey(link.hash)).toEqual(key);
    expect(parseReceiptKey(`#k=${key.privateKey.toUpperCase()}`)).toEqual(key);
    expect(parseReceiptKey("")).toBeNull();
    expect(parseReceiptKey("#k=")).toBeNull();
    expect(parseReceiptKey("#k=zz")).toBeNull();
    expect(parseReceiptKey(`#k=${"0".repeat(64)}`)).toBeNull(); // not a valid secret key
  });
});

describe("buyer checkout key with a receipt code", () => {
  const codeAttempt = (paymentId: string, registeredAt = 1) => {
    const code = newReceiptCode();
    const { pubkey } = receiptKeyFromCode(code, paymentId);
    return {
      code: codeHex(code),
      pubkey,
      refundAddress: "tark1own",
      registeredAt,
      kind: "code" as const,
    };
  };

  it("round-trips a code record and derives its key", () => {
    const storage = memoryStorage();
    const record = codeAttempt(ID);
    expect(addCheckoutAttempt(ID, record, storage)).toBe(true);
    expect(readCheckoutKeys(ID, storage)).toEqual([record]);
    expect(recordPrivateKey(record, ID)).toBe(
      receiptKeyFromCode(codeFromHex(record.code)!, ID).privateKey
    );
  });

  it("drops a code record whose pubkey is another payment's", () => {
    const storage = memoryStorage();
    const other = codeAttempt("pay_" + "cd".repeat(16));
    storage.setItem(`pay:${ID}`, JSON.stringify({ keys: [other, { ...other, code: "zz" }] }));
    expect(readCheckoutKeys(ID, storage)).toEqual([]);
  });

  it("forgets both the code and the private key once the link is saved", () => {
    const storage = memoryStorage();
    const record = codeAttempt(ID, 2);
    addCheckoutAttempt(ID, record, storage);
    forgetCheckoutPrivateKey(ID, record.pubkey, storage);
    expect(readCheckoutKeys(ID, storage)).toEqual([
      { pubkey: record.pubkey, refundAddress: "tark1own", registeredAt: 2, kind: "code" },
    ]);
    expect(storage.map.get(`pay:${ID}`)).not.toContain(record.code);
  });

  it("marks a code record written before `kind` existed as code-born", () => {
    const storage = memoryStorage();
    const { code, pubkey, refundAddress, registeredAt } = codeAttempt(ID, 4);
    const old = { code, pubkey, refundAddress, registeredAt };
    storage.setItem(`pay:${ID}`, JSON.stringify({ keys: [old] }));
    expect(readCheckoutKeys(ID, storage)).toEqual([{ ...old, kind: "code" }]);
  });

  it("keeps a legacy record unmarked once its key is forgotten", () => {
    const storage = memoryStorage();
    const legacy = attempt("tark1legacy", 5);
    addCheckoutAttempt(ID, legacy, storage);
    forgetCheckoutPrivateKey(ID, legacy.pubkey, storage);
    expect(readCheckoutKeys(ID, storage)[0].kind).toBeUndefined();
  });

  it("still parses a legacy privateKey record and returns its key", () => {
    const storage = memoryStorage();
    const legacy = attempt("tark1legacy", 3);
    addCheckoutAttempt(ID, legacy, storage);
    const [read] = readCheckoutKeys(ID, storage);
    expect(read).toEqual(legacy);
    expect(recordPrivateKey(read, ID)).toBe(legacy.privateKey);
  });

  it("has no key once forgotten", () => {
    const record = codeAttempt(ID);
    expect(
      recordPrivateKey({ pubkey: record.pubkey, refundAddress: "x", registeredAt: 1 }, ID)
    ).toBeNull();
  });
});

describe("pickReceiptKey", () => {
  const code = newReceiptCode();
  const mine = receiptKeyFromCode(code, ID);
  const staleCode = newReceiptCode();
  const stale = {
    pubkey: receiptKeyFromCode(staleCode, ID).pubkey,
    code: codeHex(staleCode),
    refundAddress: "x",
    registeredAt: 1,
  };

  it("lets a typed code win over a stale local attempt", () => {
    const picked = pickReceiptKey({
      paymentId: ID,
      records: [stale],
      buyerPubkey: mine.pubkey,
      legacy: null,
      typed: mine,
    });
    expect(picked).toEqual({ key: mine, source: "code" });
  });

  it("lets a legacy link win over a stale local attempt", () => {
    const legacy = newBuyerKey();
    const picked = pickReceiptKey({
      paymentId: ID,
      records: [stale],
      buyerPubkey: legacy.pubkey,
      legacy,
      typed: null,
    });
    expect(picked?.source).toBe("legacy-link");
  });

  it("uses the matching local record, and the newest while the buyer is unknown", () => {
    const own = { ...stale, pubkey: mine.pubkey, code: codeHex(code) };
    expect(
      pickReceiptKey({
        paymentId: ID,
        records: [own, stale],
        buyerPubkey: mine.pubkey,
        legacy: null,
        typed: null,
      })?.source
    ).toBe("local");
    expect(
      pickReceiptKey({
        paymentId: ID,
        records: [own, stale],
        buyerPubkey: null,
        legacy: null,
        typed: null,
      })?.key.pubkey
    ).toBe(stale.pubkey);
  });

  it("returns the typed key when nothing matches, so the page can reject it", () => {
    const picked = pickReceiptKey({
      paymentId: ID,
      records: [stale],
      buyerPubkey: newBuyerKey().pubkey,
      legacy: null,
      typed: mine,
    });
    expect(picked?.source).toBe("code");
  });
});
