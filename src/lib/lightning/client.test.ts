import { describe, expect, it } from "vitest";

import { createInvoice, type SwapClient } from "@/lib/lightning/client";
import { SwapStorageError } from "@/lib/lightning/store";

const sats = (amount: number) => ({ asset: "x", amount: BigInt(amount) });
const failing = (error: Error) =>
  ({
    quote: async () => ({ take: sats(700), give: sats(752), fee: sats(52) }),
    receive: () => Promise.reject(error),
  }) as unknown as SwapClient;

describe("createInvoice", () => {
  it("names the browser's storage only when it is what failed", async () => {
    const storage = new SwapStorageError();
    // The package wraps a covenant's failure and passes a record's on.
    const wrapped = new Error("failed to register the lockup contract", { cause: storage });
    await expect(createInvoice(failing(wrapped), 700)).rejects.toBe(storage);
    await expect(createInvoice(failing(storage), 700)).rejects.toBe(storage);
    const operator = new Error("failed to register", { cause: new Error("operator offline") });
    await expect(createInvoice(failing(operator), 700)).rejects.toBe(operator);
  });
});
