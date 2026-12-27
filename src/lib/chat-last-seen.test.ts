import { describe, expect, it } from "vitest";
import { readLastSeen, writeLastSeen } from "@/lib/chat-last-seen";

const memory = () => {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
};

describe("chat last seen", () => {
  it("remembers one hash per payment", () => {
    const s = memory();
    writeLastSeen("pay_a", "ab".repeat(32), s);
    expect(readLastSeen("pay_a", s)).toBe("ab".repeat(32));
    expect(readLastSeen("pay_b", s)).toBeNull();
  });

  it("ignores a value that is not a hash", () => {
    const s = memory();
    writeLastSeen("pay_a", "hello", s);
    expect(readLastSeen("pay_a", s)).toBeNull();
  });

  it("never throws when storage does", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
    };
    expect(readLastSeen("pay_a", broken)).toBeNull();
    expect(() => writeLastSeen("pay_a", "ab".repeat(32), broken)).not.toThrow();
    expect(readLastSeen("pay_a", null)).toBeNull();
  });
});
