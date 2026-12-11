import { describe, expect, it } from "vitest";
import { addFlag, parseFlags } from "./payment-flags";

describe("payment flags", () => {
  it("is a sorted comma-separated set", () => {
    expect(addFlag(null, "swept")).toBe("swept");
    expect(addFlag("swept", "extra_coin")).toBe("extra_coin,swept");
    expect(addFlag("extra_coin,swept", "swept")).toBe("extra_coin,swept");
    expect(parseFlags("swept,extra_coin,swept")).toEqual(["extra_coin", "swept"]);
  });

  it("ignores unknown or empty values", () => {
    expect(parseFlags(null)).toEqual([]);
    expect(parseFlags("")).toEqual([]);
    expect(parseFlags("nope,underpaid")).toEqual(["underpaid"]);
  });
});
