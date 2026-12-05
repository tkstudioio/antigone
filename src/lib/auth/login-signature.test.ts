import { describe, expect, it } from "vitest";
import { verifyLoginSignature } from "@/lib/auth/login-signature";
import { loginChallengeMessage } from "@/lib/auth/signed-envelope";
import { signMessage } from "@/lib/auth/signature";
import { testKey } from "@/test/sign-request";

describe("login challenge signature", () => {
  it("pins the exact message", () => {
    expect(loginChallengeMessage("n0", "02ab")).toBe("antigone-pay:login n0 02ab");
  });

  it("accepts a tagged signature and rejects the untagged one", () => {
    const { privateKey, pubkey } = testKey();
    const nonce = "abc123";
    const tagged = signMessage(loginChallengeMessage(nonce, pubkey), privateKey);
    const untagged = signMessage(`${nonce} ${pubkey}`, privateKey);
    expect(verifyLoginSignature(nonce, pubkey, tagged)).toBe(true);
    expect(verifyLoginSignature(nonce, pubkey, untagged)).toBe(false);
  });
});
