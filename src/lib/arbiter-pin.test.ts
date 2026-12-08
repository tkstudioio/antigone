import { describe, expect, it } from "vitest";
import {
  acknowledgeArbiter,
  checkArbiter,
  isArbiterBlocked,
  readAcknowledgedArbiters,
  readArbiterPin,
  sameArbiter,
  writeArbiterPin,
  type PinStorage,
} from "@/lib/arbiter-pin";

const A = `02${"a".repeat(64)}`;
const B = `03${"b".repeat(64)}`;

function memoryStorage(): PinStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
}

const throwingStorage: PinStorage = {
  getItem: () => {
    throw new Error("denied");
  },
  setItem: () => {
    throw new Error("denied");
  },
};

describe("arbiter pin (TOFU)", () => {
  it("pins the first arbiter it sees", () => {
    const storage = memoryStorage();
    expect(checkArbiter(A, storage)).toMatchObject({ status: "pinned", pinned: A });
    expect(readArbiterPin(storage)).toBe(A);
  });

  it("matches the pin case-insensitively", () => {
    const storage = memoryStorage();
    writeArbiterPin(A, storage);
    expect(checkArbiter(A.toUpperCase(), storage).status).toBe("match");
    expect(sameArbiter(A, A.toUpperCase())).toBe(true);
    expect(sameArbiter(A, null)).toBe(false);
  });

  it("blocks a different arbiter until it is acknowledged", () => {
    const storage = memoryStorage();
    writeArbiterPin(A, storage);
    const check = checkArbiter(B, storage);
    expect(check.status).toBe("mismatch");
    expect(isArbiterBlocked(check)).toBe(true);

    acknowledgeArbiter(B, storage);
    expect(readAcknowledgedArbiters(storage)).toEqual([B]);
    const acknowledged = checkArbiter(B, storage);
    expect(acknowledged.status).toBe("acknowledged");
    expect(isArbiterBlocked(acknowledged)).toBe(false);
    // The pin itself never moves.
    expect(readArbiterPin(storage)).toBe(A);
  });

  it("degrades to unpinned when storage is unavailable, never throwing", () => {
    expect(checkArbiter(A, throwingStorage)).toMatchObject({ status: "unpinned", pinned: null });
    expect(checkArbiter(A, null).status).toBe("unpinned");
    expect(readArbiterPin(throwingStorage)).toBeNull();
    expect(writeArbiterPin(A, throwingStorage)).toBe(false);
    expect(acknowledgeArbiter(A, throwingStorage)).toBe(false);
    expect(readAcknowledgedArbiters(throwingStorage)).toEqual([]);
    expect(isArbiterBlocked(null)).toBe(false);
  });
});
