import { describe, expect, it } from "vitest";
import { generateMnemonic } from "@/lib/utils";
import { normalizeMnemonic, seedPhraseProblem } from "@/lib/auth/seed-phrase";

describe("seedPhraseProblem", () => {
  it("accepts a generated phrase, whatever the spacing and case", () => {
    const mnemonic = generateMnemonic();
    expect(seedPhraseProblem(mnemonic)).toBeNull();
    expect(seedPhraseProblem(`  ${mnemonic.toUpperCase().replaceAll(" ", "\n ")} `)).toBeNull();
    expect(seedPhraseProblem(generateMnemonic(24))).toBeNull();
  });

  it("rejects an empty input and a wrong word count", () => {
    expect(seedPhraseProblem("   ")).toMatch(/Enter your seed phrase/);
    expect(seedPhraseProblem("abandon abandon")).toMatch(/you entered 2/);
    expect(seedPhraseProblem(Array(13).fill("abandon").join(" "))).toMatch(/you entered 13/);
  });

  it("rejects words outside the list and a bad checksum", () => {
    const words = generateMnemonic().split(" ");
    expect(seedPhraseProblem([...words.slice(0, 11), "notaword"].join(" "))).toMatch(/not a valid/);
    expect(seedPhraseProblem(Array(12).fill("abandon").join(" "))).toMatch(/not a valid/);
  });
});

describe("normalizeMnemonic", () => {
  it("collapses whitespace and lowercases", () => {
    expect(normalizeMnemonic("  Foo\n BAR  baz ")).toBe("foo bar baz");
  });
});
