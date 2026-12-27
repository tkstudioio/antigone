import { describe, expect, it } from "vitest";
import { addFlag, liveFlags, parseFlags } from "./payment-flags";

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

describe("liveFlags", () => {
  it("drops spend_failing and unreadable once the payment settled, and nothing else", () => {
    expect(liveFlags(parseFlags("swept,unreadable"), "released")).toEqual(["swept"]);
    expect(liveFlags(parseFlags("swept,unreadable"), "paid")).toEqual(["swept", "unreadable"]);
    const flags = parseFlags("extra_coin,spend_failing");
    expect(liveFlags(flags, "paid")).toEqual(["extra_coin", "spend_failing"]);
    expect(liveFlags(flags, "disputed")).toEqual(["extra_coin", "spend_failing"]);
    for (const settled of ["released", "refunded", "resolved"] as const) {
      expect(liveFlags(flags, settled)).toEqual(["extra_coin"]);
    }
  });
});
