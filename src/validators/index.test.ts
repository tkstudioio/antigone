import { describe, expect, it } from "vitest";
import {
  challengeSchema,
  loginSchema,
  pubkeySchema,
  registerSchema,
  usernameSchema,
} from "@/validators";

const X = "ab".repeat(32); // 64 hex chars: an x-only key

describe("pubkeySchema", () => {
  it("accepts a compressed pubkey with an 02 or 03 prefix", () => {
    expect(pubkeySchema.safeParse(`02${X}`).success).toBe(true);
    expect(pubkeySchema.safeParse(`03${X}`).success).toBe(true);
  });

  it("rejects x-only, uppercase, other prefixes and wrong lengths", () => {
    for (const bad of [X, `02${X.toUpperCase()}`, `04${X}`, `02${X}00`, `02${X.slice(2)}`, ""]) {
      expect(pubkeySchema.safeParse(bad).success).toBe(false);
    }
  });

  it("is enforced by the challenge, login and register schemas", () => {
    expect(challengeSchema.safeParse({ pubkey: X }).success).toBe(false);
    expect(loginSchema.safeParse({ pubkey: X, nonce: "n", signature: "s" }).success).toBe(false);
    expect(registerSchema.safeParse({ pubkey: X, username: "shop" }).success).toBe(false);
    expect(registerSchema.safeParse({ pubkey: `02${X}`, username: "shop" }).success).toBe(true);
  });
});

describe("usernameSchema", () => {
  it("trims and accepts 2..32 characters", () => {
    expect(usernameSchema.parse("  ab  ")).toBe("ab");
    expect(usernameSchema.safeParse("a".repeat(32)).success).toBe(true);
  });

  it("rejects shorter than 2 (after trimming) and longer than 32", () => {
    expect(usernameSchema.safeParse("a").success).toBe(false);
    expect(usernameSchema.safeParse("  a  ").success).toBe(false);
    expect(usernameSchema.safeParse("a".repeat(33)).success).toBe(false);
  });

  it("is enforced by the register schema", () => {
    expect(registerSchema.safeParse({ pubkey: `02${X}`, username: "a" }).success).toBe(false);
  });
});
