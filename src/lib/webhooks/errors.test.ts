import { describe, expect, it } from "vitest";
import { webhookErrorCode, webhookErrorText } from "./errors";
import { WebhookTargetError } from "./send";

describe("webhookErrorCode", () => {
  it("never keeps node's message, which names addresses and ports", () => {
    const refused = Object.assign(new Error("connect ECONNREFUSED 93.184.215.14:8443"), {
      code: "ECONNREFUSED",
    });
    expect(webhookErrorCode(refused)).toBe("connection_failed");
    expect(webhookErrorCode(Object.assign(new Error(), { code: "EHOSTUNREACH" }))).toBe(
      "connection_failed"
    );
    expect(webhookErrorCode(undefined)).toBe("connection_failed");
  });

  it("tells timeouts, certificates and refused targets apart", () => {
    expect(webhookErrorCode(new DOMException("x", "TimeoutError"))).toBe("timeout");
    for (const code of [
      "CERT_HAS_EXPIRED",
      "ERR_TLS_CERT_ALTNAME_INVALID",
      "SELF_SIGNED_CERT_IN_CHAIN",
    ]) {
      expect(webhookErrorCode({ code })).toBe("tls_failed");
    }
    expect(webhookErrorCode(new WebhookTargetError("not_public_address"))).toBe(
      "not_public_address"
    );
  });
});

describe("webhookErrorText", () => {
  it("shows a code's text, and an older stored message as it is", () => {
    expect(webhookErrorText("timeout")).toBe("No answer within 10 seconds");
    expect(webhookErrorText("Timed out after 10 s")).toBe("Timed out after 10 s");
    expect(webhookErrorText(null)).toBeNull();
  });
});
