import { describe, expect, it } from "vitest";
import { currentAudience } from "@/lib/auth/audience";
import { signMessage } from "@/lib/auth/signature";
import { bodySha256Hex, canonicalSignedMessage } from "@/lib/auth/signed-envelope";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { testKey } from "@/test/sign-request";
import { disputeAccess, verifyDisputeReason, verifyVerdictRecord } from "./dispute-evidence";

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
  const envelope = {
    audience: currentAudience(),
    method,
    path,
    ts: 1_700_000_000_000,
    nonce: crypto.randomUUID(),
  };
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

describe("disputeAccess", () => {
  const base = {
    verified: true,
    proven: true,
    coinLive: true,
    stranded: false,
    ended: false,
    verdictSigned: false,
    status: "disputed",
  };

  it("a contract that only checks out proves nothing: no buyer, no chat", () => {
    expect(disputeAccess({ ...base, proven: false, coinLive: false })).toEqual({
      trust: "consistent",
      chat: false,
      verdictForm: true, // offered, but with no coin nothing can be signed
      closed: false,
    });
    expect(disputeAccess({ ...base, verified: false })).toEqual({
      trust: "claimed",
      chat: false,
      verdictForm: false,
      closed: false,
    });
  });

  it("a closed dispute stays proven, with nothing left to decide", () => {
    expect(
      disputeAccess({ ...base, coinLive: false, verdictSigned: true, status: "resolved" })
    ).toEqual({ trust: "proven", chat: true, verdictForm: false, closed: true });
  });

  it("closes as soon as the network shows how it ended, before the gateway's status moves", () => {
    expect(disputeAccess({ ...base, coinLive: false, ended: true })).toEqual({
      trust: "proven",
      chat: true,
      verdictForm: false,
      closed: true,
    });
  });

  it("the gateway's word closes nothing while the funds are there", () => {
    expect(disputeAccess({ ...base, status: "resolved" })).toMatchObject({
      verdictForm: true,
      closed: false,
    });
    expect(disputeAccess({ ...base, coinLive: false, status: "refunded" }).closed).toBe(true);
  });

  it("offers no verdict on a coin put on-chain, but keeps the chat; another live coin is decided", () => {
    const gone = { ...base, coinLive: false, stranded: true };
    expect(disputeAccess(gone)).toEqual({
      trust: "proven",
      chat: true,
      verdictForm: false,
      closed: false,
    });
    expect(disputeAccess({ ...gone, coinLive: true }).verdictForm).toBe(true);
  });

  it("a verdict record never hides the form while the funds are there", () => {
    expect(disputeAccess({ ...base, verdictSigned: true }).verdictForm).toBe(true);
    expect(disputeAccess({ ...base, verdictSigned: true, status: "resolved" }).verdictForm).toBe(
      true
    );
  });
});
