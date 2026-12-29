import { describe, expect, it } from "vitest";
import {
  merchantCheckoutSettingsSchema,
  challengeSchema,
  loginSchema,
  merchantSettingsSchema,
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

  it("normalizes to NFKC and collapses inner whitespace", () => {
    expect(usernameSchema.parse("\uFF53\uFF48\uFF4F\uFF50")).toBe("shop");
    expect(usernameSchema.parse("Caff\u00E8 \t  Roma")).toBe("Caff\u00E8 Roma");
    expect(usernameSchema.parse("Caffe\u0300")).toBe("Caff\u00E8");
    expect(usernameSchema.parse("j.doe_2-b")).toBe("j.doe_2-b");
  });

  it("rejects look-alike alphabets, invisible characters and symbols", () => {
    for (const bad of ["sh\u043Ep", "sh\u200Bop", "sh\u202Eop", "shop!", "a@b", "a\u00D7b"]) {
      expect(usernameSchema.safeParse(bad).success, bad).toBe(false);
    }
  });

  it("reserves role and brand names, however they are spelled", () => {
    for (const bad of ["admin", "ADMIN", "Ad-min", "Antigone Pay", "arbiter", "support"]) {
      expect(usernameSchema.safeParse(bad).error?.issues[0]?.message, bad).toBe(
        "This username is reserved"
      );
    }
    expect(usernameSchema.safeParse("admiral").success).toBe(true);
  });

  it("is enforced by the register schema", () => {
    expect(registerSchema.safeParse({ pubkey: `02${X}`, username: "a" }).success).toBe(false);
  });
});

describe("merchantSettingsSchema display name", () => {
  const { displayName } = merchantSettingsSchema.shape;

  it("strips zero-width and control characters", () => {
    expect(displayName.parse("\u200BCaff\u00E8\u202E Roma\u0007")).toBe("Caff\u00E8 Roma");
  });

  it("rejects a name made only of invisible characters", () => {
    expect(displayName.safeParse("\u200B\uFEFF").success).toBe(false);
  });
});

describe("merchantCheckoutSettingsSchema: defaultCurrency", () => {
  const BODY = { defaultLinkTtlMinutes: null, defaultSuccessUrl: null, defaultCancelUrl: null };

  it("is optional: left out it stays left out", () => {
    expect(merchantCheckoutSettingsSchema.parse(BODY)).toStrictEqual(BODY);
  });

  it.each(["USD", "EUR", null])("takes %s", (defaultCurrency) => {
    expect(merchantCheckoutSettingsSchema.parse({ ...BODY, defaultCurrency })).toEqual({
      ...BODY,
      defaultCurrency,
    });
  });

  it.each(["GBP", "sats", "eur", ""])("refuses %j", (defaultCurrency) => {
    expect(merchantCheckoutSettingsSchema.safeParse({ ...BODY, defaultCurrency }).success).toBe(
      false
    );
  });
});
