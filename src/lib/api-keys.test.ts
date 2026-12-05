import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { generateApiKey } from "@/lib/api-keys";

describe("generateApiKey", () => {
  it("builds sk_ + 32 base64url bytes, a 12-char prefix and the sha256 hex hash", () => {
    const { secret, prefix, hash } = generateApiKey();
    expect(secret).toMatch(/^sk_[A-Za-z0-9_-]{43}$/);
    expect(prefix).toBe(secret.slice(0, 12));
    expect(hash).toBe(createHash("sha256").update(secret).digest("hex"));
  });

  it("is random", () => {
    expect(generateApiKey().secret).not.toBe(generateApiKey().secret);
  });
});
