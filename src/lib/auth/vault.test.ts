import { describe, expect, it } from "vitest";
import { decryptMnemonic, encryptMnemonic } from "@/lib/auth/vault";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

describe("vault", () => {
  it("round-trips with the right passphrase", async () => {
    const vault = await encryptMnemonic(MNEMONIC, "pw");
    expect(await decryptMnemonic(vault, "pw")).toBe(MNEMONIC);
  });

  it("rejects the wrong passphrase", async () => {
    const vault = await encryptMnemonic(MNEMONIC, "pw");
    await expect(decryptMnemonic(vault, "nope")).rejects.toThrow("Wrong passphrase");
  });
});
