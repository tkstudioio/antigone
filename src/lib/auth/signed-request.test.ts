import { afterEach, describe, expect, it, vi } from "vitest";
import { testKey } from "@/test/sign-request";
import { SignedRequestError, postSigned } from "./signed-request";

afterEach(() => vi.unstubAllGlobals());

describe("postSigned", () => {
  it("throws the server's error with its HTTP status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "Not on this contract version" }, { status: 409 }))
    );
    const error = await postSigned("/pay/x/contract", {}, testKey().privateKey).catch(
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(SignedRequestError);
    expect(error).toMatchObject({ status: 409, message: "Not on this contract version" });
  });
});
