import { beforeAll, describe, expect, it } from "vitest";

let sym: typeof import("@/lib/crypto/symmetric");

beforeAll(async () => {
  process.env.AT_REST_KEY = Buffer.alloc(32, 1).toString("base64");
  sym = await import("@/lib/crypto/symmetric");
});

describe("symmetric", () => {
  it("round-trips a string and uses a fresh iv each time", () => {
    const a = sym.encryptString("whsec_abc");
    expect(sym.decryptString(a)).toBe("whsec_abc");
    expect(sym.encryptString("whsec_abc")).not.toBe(a);
  });

  it("rejects a tampered blob", () => {
    const blob = Buffer.from(sym.encryptString("secret"), "base64");
    blob[blob.length - 1] ^= 1;
    expect(() => sym.decryptString(blob.toString("base64"))).toThrow();
  });
});
