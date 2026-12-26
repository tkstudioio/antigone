import { describe, expect, it } from "vitest";
import { parseOrigins } from "@/lib/auth/previous-origins";

describe("parseOrigins (NEXT_PUBLIC_PREVIOUS_ORIGINS)", () => {
  it("is empty when unset", () => {
    expect(parseOrigins(undefined)).toEqual([]);
    expect(parseOrigins(" , ")).toEqual([]);
  });

  it("normalizes and deduplicates origins", () => {
    expect(parseOrigins("https://Old.example, https://old.example/,http://localhost:3000")).toEqual(
      ["https://old.example", "http://localhost:3000"]
    );
  });

  it("throws on anything that is not an origin", () => {
    for (const bad of [
      "old.example",
      "https://old.example/pay",
      "https://old.example/?a=1",
      "https://old.example?",
      "https://user@old.example",
      "ftp://old.example",
      "*",
    ]) {
      expect(() => parseOrigins(`https://ok.example,${bad}`)).toThrow(
        "NEXT_PUBLIC_PREVIOUS_ORIGINS"
      );
    }
  });
});
