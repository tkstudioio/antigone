import { describe, expect, it, vi } from "vitest";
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

  // The count is read back from localStorage, so it is not trusted.
  it.each([1, 599_999, 10_000_001, 600_000.5, Number.NaN, "600000"])(
    "refuses a stored iteration count of %s before deriving anything",
    async (iterations) => {
      const vault = await encryptMnemonic(MNEMONIC, "pw");
      const derive = vi.spyOn(crypto.subtle, "deriveKey");
      await expect(
        decryptMnemonic({ ...vault, iterations: iterations as number }, "pw")
      ).rejects.toThrow("damaged");
      expect(derive).not.toHaveBeenCalled();
      derive.mockRestore();
    }
  );
});
