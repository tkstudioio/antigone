import { describe, expect, it } from "vitest";
import {
  addCheckoutAttempt,
  touchAttempt,
  retryAction,
  findCheckoutKey,
  isStorageWritable,
  MAX_CHECKOUT_ATTEMPTS,
  newBuyerKey,
  readCheckoutKeys,
  readPaymentLink,
  savePaymentLink,
  recordPrivateKey,
  pendingAttempt,
  pickReceiptKey,
  refundChoiceOf,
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

  it("touchAttempt rewrites only that record's registeredAt", () => {
    const storage = memoryStorage();
    const a = attempt("tark1a", 1_800_000_000);
    const b = attempt("tark1b", 1_800_000_100);
    addCheckoutAttempt(ID, a, storage);
    addCheckoutAttempt(ID, b, storage);
    expect(touchAttempt(ID, a.pubkey, 1_800_009_999, storage)).toBe(true);
    expect(readCheckoutKeys(ID, storage)).toEqual([{ ...a, registeredAt: 1_800_009_999 }, b]);
    expect(touchAttempt(ID, newBuyerKey().pubkey, 5, storage)).toBe(false);
  });

  it("retryAction decides from the fetched view", () => {
    const a = attempt("tark1a", 1_800_000_000);
    const other = newBuyerKey().pubkey;
    expect(retryAction(null, [a])).toBe("post");
    expect(retryAction({ contract: null }, [a])).toBe("touch");
    expect(retryAction({ contract: { buyerPubkey: a.pubkey } }, [a])).toBe("resolve");
    expect(retryAction({ contract: { buyerPubkey: other } }, [a])).toBe("post");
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

  it("keeps the payment's link beside the keys, whichever is written first", () => {
    const storage = memoryStorage();
    const link = { pin: "a".repeat(32), token: "b".repeat(32) };
    expect(savePaymentLink(ID, link, storage)).toBe(true);
    const first = attempt("tark1a", 1_800_000_000);
    addCheckoutAttempt(ID, first, storage);
    expect(readPaymentLink(ID, storage)).toEqual(link);
    expect(readCheckoutKeys(ID, storage)).toEqual([first]);
    // The same link writes nothing; the token follows the gateway's key, the pin never changes.
    expect(savePaymentLink(ID, link, storage)).toBe(false);
    const rotated = { ...link, token: "c".repeat(32) };
    expect(savePaymentLink(ID, rotated, storage)).toBe(true);
    expect(savePaymentLink(ID, { ...link, pin: "d".repeat(32) }, storage)).toBe(false);
    expect(readPaymentLink(ID, storage)).toEqual(rotated);
    expect(readCheckoutKeys(ID, storage)).toEqual([first]);
    storage.map.set(`pay:${ID}`, JSON.stringify({ keys: [], link: "damaged" }));
    expect(readPaymentLink(ID, storage)).toBeNull();
    expect(savePaymentLink(ID, link, null)).toBe(false);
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

  it("keeps what the buyer chose for refunds", () => {
    const storage = memoryStorage();
    const external = { ...codeAttempt(ID, 7), refundTo: "external" as const };
    const lightning = { ...codeAttempt(ID, 8), refundLightning: "ann@example.com" };
    addCheckoutAttempt(ID, external, storage);
    addCheckoutAttempt(ID, lightning, storage);
    const read = readCheckoutKeys(ID, storage);
    expect(read).toEqual([external, lightning]);
    expect(read.map(refundChoiceOf)).toEqual([
      { address: external.refundAddress },
      { lightning: "ann@example.com" },
    ]);
    expect(refundChoiceOf(codeAttempt(ID, 9))).toEqual({});
  });

  it("marks a code record written before `kind` existed as code-born", () => {
    const storage = memoryStorage();
    const { code, pubkey, refundAddress, registeredAt } = codeAttempt(ID, 4);
    const old = { code, pubkey, refundAddress, registeredAt };
    storage.setItem(`pay:${ID}`, JSON.stringify({ keys: [old] }));
    expect(readCheckoutKeys(ID, storage)).toEqual([{ ...old, kind: "code" }]);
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

describe("pendingAttempt", () => {
  const rec = (n: number, extra: object) => ({
    pubkey: "02" + "ab".repeat(32),
    refundAddress: "x",
    registeredAt: n,
    ...extra,
  });
  it("is null for no records, or only saved ones", () => {
    expect(pendingAttempt([])).toBeNull();
    expect(pendingAttempt([rec(1, { kind: "code" })])).toBeNull();
  });
  it("returns the newest record that still holds a code", () => {
    const older = rec(1, { code: "a".repeat(32) });
    const newer = rec(2, { code: "b".repeat(32) });
    expect(pendingAttempt([older, newer])).toBe(newer);
    expect(pendingAttempt([older, newer, rec(3, {})])).toBe(newer);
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
      typed: mine,
    });
    expect(picked).toEqual({ key: mine, source: "code" });
  });

  it("uses the matching local record, and the newest while the buyer is unknown", () => {
    const own = { ...stale, pubkey: mine.pubkey, code: codeHex(code) };
    expect(
      pickReceiptKey({
        paymentId: ID,
        records: [own, stale],
        buyerPubkey: mine.pubkey,
        typed: null,
      })?.source
    ).toBe("local");
    expect(
      pickReceiptKey({
        paymentId: ID,
        records: [own, stale],
        buyerPubkey: null,
        typed: null,
      })?.key.pubkey
    ).toBe(stale.pubkey);
  });

  it("returns the typed key when nothing matches, so the page can reject it", () => {
    const picked = pickReceiptKey({
      paymentId: ID,
      records: [stale],
      buyerPubkey: newBuyerKey().pubkey,
      typed: mine,
    });
    expect(picked?.source).toBe("code");
  });
});
