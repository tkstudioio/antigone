import { describe, expect, it } from "vitest";
import { signMessage } from "@/lib/auth/signature";
import { bodySha256Hex, canonicalSignedMessage } from "@/lib/auth/signed-envelope";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { testKey } from "@/test/sign-request";
import { verifyDisputeReason, verifyVerdictRecord } from "./dispute-evidence";

const ID = "pay_" + "ab".repeat(16);
const OTHER = "pay_" + "cd".repeat(16);
const TXID = "11".repeat(32);

function record(
  key: ReturnType<typeof testKey>,
  path: string,
  body: unknown,
  method = "POST"
): SignedActionRecord {
  const text = JSON.stringify(body);
  const bodySha256 = bodySha256Hex(new TextEncoder().encode(text));
  const envelope = { method, path, ts: 1_700_000_000_000, nonce: crypto.randomUUID() };
  return {
    id: 1,
    pubkey: key.pubkey,
    ...envelope,
    bodySha256,
    body: text,
    signature: signMessage(canonicalSignedMessage({ ...envelope, bodySha256 }), key.privateKey),
  };
}

describe("verifyDisputeReason", () => {
  const buyer = testKey();
  const path = `/api/pay/${ID}/dispute`;
  const body = { reason: "Never arrived", txid: TXID };

  it("returns the signed reason of the verified buyer", () => {
    expect(verifyDisputeReason(record(buyer, path, body), buyer.pubkey, ID)).toEqual({
      ok: true,
      body,
    });
  });

  it("refuses a missing record, another signer, payment, method or body", () => {
    const bad = [
      null,
      record(testKey(), path, body),
      record(buyer, `/api/pay/${OTHER}/dispute`, body),
      record(buyer, path, body, "PUT"),
      record(buyer, path, { reason: "no txid" }),
      { ...record(buyer, path, body), body: JSON.stringify({ ...body, reason: "I am happy" }) },
      // Signed by someone else but attributed to the buyer.
      { ...record(testKey(), path, body), pubkey: buyer.pubkey },
    ];
    for (const r of bad) expect(verifyDisputeReason(r, buyer.pubkey, ID).ok).toBe(false);
  });
});

describe("verifyVerdictRecord", () => {
  it("accepts only this arbiter's verdict on this payment", () => {
    const arbiter = testKey();
    const signed = record(arbiter, `/api/admin/disputes/${ID}/verdict`, {
      buyerAmount: 700,
      txid: TXID,
    });
    expect(verifyVerdictRecord(signed, arbiter.pubkey, ID)).toEqual({
      ok: true,
      body: { buyerAmount: 700, txid: TXID },
    });
    expect(verifyVerdictRecord(signed, arbiter.pubkey, OTHER).ok).toBe(false);
    expect(verifyVerdictRecord(signed, testKey().pubkey, ID).ok).toBe(false);
  });
});
