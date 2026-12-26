import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyLoginSignature } from "@/lib/auth/login-signature";
import { loginChallengeMessage } from "@/lib/auth/signed-envelope";
import { signMessage } from "@/lib/auth/signature";
import { testKey } from "@/test/sign-request";

describe("login challenge signature", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("pins the exact message", () => {
    expect(loginChallengeMessage("https://pay.example", "n0", "02ab")).toBe(
      "antigone-pay:login https://pay.example n0 02ab"
    );
  });

  it("refuses a challenge signed on another origin, previous ones included", () => {
    vi.stubEnv("APP_URL", "https://pay.example");
    vi.stubEnv("NEXT_PUBLIC_PREVIOUS_ORIGINS", "https://old.example");
    const { privateKey, pubkey } = testKey();
    const signedOn = (origin: string) =>
      verifyLoginSignature(
        "n0",
        pubkey,
        signMessage(loginChallengeMessage(origin, "n0", pubkey), privateKey)
      );
    expect(signedOn("https://pay.example")).toBe(true);
    expect(signedOn("https://preview.example")).toBe(false);
    expect(signedOn("https://old.example")).toBe(false);
  });

  it("accepts a tagged signature and rejects the untagged one", () => {
    const { privateKey, pubkey } = testKey();
    const nonce = "abc123";
    const tagged = signMessage(
      loginChallengeMessage("http://localhost:3000", nonce, pubkey),
      privateKey
    );
    const untagged = signMessage(`${nonce} ${pubkey}`, privateKey);
    expect(verifyLoginSignature(nonce, pubkey, tagged)).toBe(true);
    expect(verifyLoginSignature(nonce, pubkey, untagged)).toBe(false);
  });
});
