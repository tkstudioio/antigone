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
    held: true,
    stranded: false,
    ended: null,
    verdictSigned: false,
    status: "disputed",
  } as const;

  it("the gateway's word closes nothing before the network was read", () => {
    const unread = { ...base, proven: false, held: null };
    for (const status of ["resolved", "refunded", "released"] as const) {
      expect(disputeAccess({ ...unread, status }).closed).toBe(false);
    }
    expect(disputeAccess({ ...unread, verified: false, status: "resolved" }).closed).toBe(false);
  });

  it("nor while disputed funds are there that cannot be told apart", () => {
    // The page then has no coin to show, but `held` still says that some are live.
    expect(disputeAccess({ ...base, held: true, status: "resolved" })).toMatchObject({
      verdictForm: true,
      closed: false,
      status: "disputed",
    });
  });

  it("names the status from the network when it shows more than the gateway", () => {
    const gone = { ...base, held: false };
    expect(disputeAccess({ ...gone, ended: "fallback" }).status).toBe("resolved");
    expect(disputeAccess({ ...gone, ended: "partialRefund" }).status).toBe("refunded");
    expect(disputeAccess(gone).status).toBe("disputed");
    expect(disputeAccess({ ...gone, held: null, status: "resolved" }).status).toBe("resolved");
  });

  it("a contract that only checks out proves nothing: no buyer, no chat", () => {
    expect(disputeAccess({ ...base, proven: false, held: false })).toEqual({
      trust: "consistent",
      chat: false,
      verdictForm: true, // offered, but with no coin nothing can be signed
      closed: false,
      status: "disputed",
    });
    expect(disputeAccess({ ...base, verified: false })).toEqual({
      trust: "claimed",
      chat: false,
      verdictForm: false,
      closed: false,
      status: "disputed",
    });
  });

  it("a closed dispute stays proven, with nothing left to decide", () => {
    expect(
      disputeAccess({ ...base, held: false, verdictSigned: true, status: "resolved" })
    ).toEqual({
      trust: "proven",
      chat: true,
      verdictForm: false,
      closed: true,
      status: "resolved",
    });
  });

  it("closes as soon as the network shows how it ended, before the gateway's status moves", () => {
    expect(disputeAccess({ ...base, held: false, ended: "arbitrate" })).toEqual({
      trust: "proven",
      chat: true,
      verdictForm: false,
      closed: true,
      status: "resolved",
    });
  });

  it("the gateway's word closes nothing while the funds are there", () => {
    expect(disputeAccess({ ...base, status: "resolved" })).toMatchObject({
      verdictForm: true,
      closed: false,
    });
    expect(disputeAccess({ ...base, held: false, status: "refunded" }).closed).toBe(true);
  });

  it("offers no verdict on a coin put on-chain, but keeps the chat; another live coin is decided", () => {
    const gone = { ...base, held: false, stranded: true };
    expect(disputeAccess(gone)).toEqual({
      trust: "proven",
      chat: true,
      verdictForm: false,
      closed: false,
      status: "disputed",
    });
    expect(disputeAccess({ ...gone, held: true }).verdictForm).toBe(true);
  });

  it("a verdict record never hides the form while the funds are there", () => {
    expect(disputeAccess({ ...base, verdictSigned: true }).verdictForm).toBe(true);
    expect(disputeAccess({ ...base, verdictSigned: true, status: "resolved" }).verdictForm).toBe(
      true
    );
  });
});
