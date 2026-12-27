import { describe, expect, it } from "vitest";
import { apiKeyHash, generateApiKey } from "@/lib/api-keys";

describe("generateApiKey", () => {
  it("builds sk_ + 32 base64url bytes, a 12-char prefix and a hash that commits to the merchant", () => {
    const { secret, prefix, hash } = generateApiKey("02aa");
    expect(secret).toMatch(/^sk_[A-Za-z0-9_-]{43}$/);
    expect(prefix).toBe(secret.slice(0, 12));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(apiKeyHash("02aa", secret));
    expect(hash).not.toBe(apiKeyHash("02bb", secret));
  });

  it("is random", () => {
    expect(generateApiKey("02aa").secret).not.toBe(generateApiKey("02aa").secret);
  });
});
