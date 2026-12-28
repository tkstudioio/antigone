import { LockupRegistrationFailed } from "@arkade-os/swap";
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
    const lockup = (cause: unknown) => new LockupRegistrationFailed({} as never, "tark1x", cause);
    const inBrowser = /^This browser could not .+, so nothing was started$/;
    await expect(createInvoice(failing(lockup(storage)), 700)).rejects.toThrow(inBrowser);
    await expect(createInvoice(failing(storage), 700)).rejects.toThrow(inBrowser);
    const refused = createInvoice(failing(lockup(new Error("operator offline"))), 700);
    await expect(refused).rejects.toThrow(/^The Lightning payment could not be set up, so nothing/);
    const other = new Error("solver offline");
    await expect(createInvoice(failing(other), 700)).rejects.toBe(other);
  });
});
