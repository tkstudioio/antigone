import { describe, expect, it } from "vitest";

import { nextLegacyRead, type CheckoutKeyRecord } from "./checkout-key";
import { CLAIM_AT_TOLERANCE_SEC } from "./contract/verify";
import { receiptPayGate } from "./receipt-pay-gate";

const NOW = 1_800_000_000;
const WINDOW = 7 * 86_400;
const TTL = 1_800;
const PUBKEY = "02" + "a".repeat(64);

const saved: CheckoutKeyRecord = {
  pubkey: PUBKEY,
  refundAddress: "tark1own",
  registeredAt: NOW - 60,
  kind: "code",
};

const base = {
  source: "code" as const,
  record: null,
  status: "awaiting_payment" as const,
  paidAmount: null,
  pastExpiry: false,
  claimAt: NOW - 60 + WINDOW,
  disputeWindowSec: WINDOW,
  checkoutTtlSec: TTL,
  nowSec: NOW,
};

describe("receiptPayGate", () => {
  it("gates a local record that still holds the code: the buyer must save it first", () => {
    const record = { ...saved, code: "ab".repeat(16) };
    expect(receiptPayGate({ ...base, source: "local", record })).toBe("save-code");
  });

  it("gates a legacy local record that still holds the private key", () => {
    const record = { ...saved, kind: undefined, privateKey: "cd".repeat(32) };
    expect(receiptPayGate({ ...base, source: "local", record })).toBe("save-link");
  });

  it("pays with a saved local record, which anchors claimAt itself", () => {
    expect(receiptPayGate({ ...base, record: saved })).toBe("pay");
    // The record's own registration time was checked by verification: no TTL rule here.
    expect(receiptPayGate({ ...base, record: saved, claimAt: NOW - 86_400 })).toBe("pay");
  });

  it("pays with no local record when the contract was registered within the checkout TTL", () => {
    expect(receiptPayGate(base)).toBe("pay");
    const edge = NOW - TTL - CLAIM_AT_TOLERANCE_SEC + WINDOW;
    expect(receiptPayGate({ ...base, claimAt: edge })).toBe("pay");
  });

  it("blocks with no local record when claimAt is older than any open checkout allows", () => {
    const stale = NOW - TTL - CLAIM_AT_TOLERANCE_SEC - 1 + WINDOW;
    expect(receiptPayGate({ ...base, claimAt: stale })).toBe("blocked");
    expect(receiptPayGate({ ...base, claimAt: null })).toBe("blocked");
  });

  it("says expired, and nothing once a coin exists or the payment moved on", () => {
    expect(receiptPayGate({ ...base, status: "expired" })).toBe("expired");
    expect(receiptPayGate({ ...base, status: "created", pastExpiry: true })).toBe("expired");
    expect(receiptPayGate({ ...base, paidAmount: 900 })).toBeNull();
    expect(receiptPayGate({ ...base, status: "paid" })).toBeNull();
  });
});

describe("nextLegacyRead", () => {
  it("keeps the key of the first read when StrictMode reads the (now empty) fragment again", () => {
    const key = { privateKey: "11".repeat(32), pubkey: PUBKEY };
    const first = nextLegacyRead({ read: false, key: null }, key);
    expect(first).toEqual({ read: true, key });
    expect(nextLegacyRead(first, null)).toEqual({ read: true, key });
  });

  it("marks the fragment read even when it held no key", () => {
    expect(nextLegacyRead({ read: false, key: null }, null)).toEqual({ read: true, key: null });
  });
});
