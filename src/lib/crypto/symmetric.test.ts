import { createCipheriv, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  decryptString,
  encryptString,
  storedFormat,
  webhookSecretContext,
} from "@/lib/crypto/symmetric";

const KEY_A = Buffer.alloc(32, 1);
const KEY_B = Buffer.alloc(32, 2);
const b64 = (key: Buffer) => key.toString("base64");
const MINE = webhookSecretContext(`02${"aa".repeat(32)}`);
const THEIRS = webhookSecretContext(`02${"bb".repeat(32)}`);

/** The format before the context binding: `[0x01][iv][tag][ct]`. */
function v1(plaintext: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), ct]).toString("base64");
}

beforeEach(() => {
  vi.stubEnv("AT_REST_KEY", b64(KEY_A));
  vi.stubEnv("AT_REST_KEY_PREVIOUS", "");
  vi.stubEnv("AT_REST_ALLOW_V1", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("encryptString / decryptString", () => {
  it("round-trips a string and uses a fresh iv each time", () => {
    const a = encryptString("whsec_abc", MINE);
    expect(decryptString(a, MINE)).toBe("whsec_abc");
    expect(encryptString("whsec_abc", MINE)).not.toBe(a);
  });

  it("does not open in another merchant's row or another field", () => {
    const stored = encryptString("whsec_abc", THEIRS);
    expect(() => decryptString(stored, MINE)).toThrow();
    expect(() => decryptString(stored, [THEIRS[0], THEIRS[1], "other_field"])).toThrow();
  });

  it("rejects a change to any byte, the version and key id included", () => {
    const stored = Buffer.from(encryptString("secret", MINE), "base64");
    for (let i = 0; i < stored.length; i++) {
      const blob = Buffer.from(stored);
      blob[i] ^= 1;
      expect(() => decryptString(blob.toString("base64"), MINE)).toThrow();
    }
    expect(() => decryptString("", MINE)).toThrow(/Not an encrypted value/);
  });

  it("requires a 32-byte key", () => {
    vi.stubEnv("AT_REST_KEY", "");
    expect(() => encryptString("x", MINE)).toThrow(/AT_REST_KEY is required/);
    vi.stubEnv("AT_REST_KEY", b64(Buffer.alloc(16)));
    expect(() => encryptString("x", MINE)).toThrow(/32 bytes/);
  });
});

describe("key rotation", () => {
  it("reads values of a previous key and writes with the current one", () => {
    const old = encryptString("whsec_abc", MINE);
    expect(storedFormat(old)).toBe("current");

    vi.stubEnv("AT_REST_KEY", b64(KEY_B));
    expect(() => decryptString(old, MINE)).toThrow(/keyring/);

    vi.stubEnv("AT_REST_KEY_PREVIOUS", `${b64(Buffer.alloc(32, 9))}, ${b64(KEY_A)}`);
    expect(decryptString(old, MINE)).toBe("whsec_abc");
    expect(() => decryptString(old, THEIRS)).toThrow();
    expect(storedFormat(old)).toBe("old-key");

    const fresh = encryptString("whsec_abc", MINE);
    expect(storedFormat(fresh)).toBe("current");
    vi.stubEnv("AT_REST_KEY_PREVIOUS", "");
    expect(decryptString(fresh, MINE)).toBe("whsec_abc");
  });
});

describe("legacy v1 values", () => {
  it("are refused unless explicitly allowed", () => {
    const stored = v1("whsec_abc", KEY_A);
    expect(storedFormat(stored)).toBe("v1");
    expect(() => decryptString(stored, MINE)).toThrow(/reencrypt/);
    expect(decryptString(stored, MINE, { allowV1: true })).toBe("whsec_abc");
    vi.stubEnv("AT_REST_ALLOW_V1", "true");
    expect(decryptString(stored, MINE)).toBe("whsec_abc");
  });

  it("open with a previous key too, and with no other", () => {
    const stored = v1("whsec_abc", KEY_A);
    vi.stubEnv("AT_REST_KEY", b64(KEY_B));
    expect(() => decryptString(stored, MINE, { allowV1: true })).toThrow(/no key/);
    vi.stubEnv("AT_REST_KEY_PREVIOUS", b64(KEY_A));
    expect(decryptString(stored, MINE, { allowV1: true })).toBe("whsec_abc");
  });
});
