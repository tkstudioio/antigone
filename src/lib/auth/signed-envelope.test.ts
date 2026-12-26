import { describe, expect, it } from "vitest";
import {
  AUDIENCE_HEADER,
  bodySha256Hex,
  canonicalSignedMessage,
  NONCE_HEADER,
  NONCE_PATTERN,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
} from "@/lib/auth/signed-envelope";

describe("signed envelope", () => {
  it("canonicalSignedMessage is byte-stable", () => {
    const message = canonicalSignedMessage({
      audience: "https://pay.example",
      method: "POST",
      path: "/api/payments?x=1",
      ts: 1700000000000,
      nonce: "n-1",
      bodySha256: "ab".repeat(32),
    });
    expect(message).toBe(
      `{"domain":"antigone-pay","v":3,"audience":"https://pay.example","method":"POST","path":"/api/payments?x=1","ts":1700000000000,"nonce":"n-1","bodySha256":"${"ab".repeat(32)}"}`
    );
  });

  it("differs from Antigone's format via domain separation", () => {
    const message = canonicalSignedMessage({
      audience: "https://pay.example",
      method: "POST",
      path: "/api/x",
      ts: 1,
      nonce: "n",
      bodySha256: "00",
    });
    expect(message.startsWith('{"domain":"antigone-pay","v":3,')).toBe(true);
  });

  it("bodySha256Hex hashes the empty body", () => {
    expect(bodySha256Hex(new Uint8Array())).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
  });

  it("uses the neutral header names", () => {
    expect([SIGNATURE_HEADER, TIMESTAMP_HEADER, NONCE_HEADER, AUDIENCE_HEADER]).toEqual([
      "x-request-signature",
      "x-request-timestamp",
      "x-request-nonce",
      "x-request-audience",
    ]);
  });
});

describe("NONCE_PATTERN", () => {
  it("accepts what the client generates (crypto.randomUUID) and rejects junk", () => {
    expect(NONCE_PATTERN.test(crypto.randomUUID())).toBe(true);
    for (const bad of ["short", "a".repeat(65), "has space ok", "semi;colon", ""]) {
      expect(NONCE_PATTERN.test(bad)).toBe(false);
    }
  });
});
