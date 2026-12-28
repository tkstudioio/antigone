import { afterEach, describe, expect, it, vi } from "vitest";
import { testKey } from "@/test/sign-request";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { bodySha256Hex, canonicalSignedMessage } from "./signed-envelope";
import { SignedRequestError, isConflict, postSigned } from "./signed-request";

afterEach(() => vi.unstubAllGlobals());

describe("postSigned", () => {
  it("signs for the page's own origin and says so in the header", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
      Response.json({})
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("window", { location: { origin: "https://preview.example" } });
    const { privateKey, pubkey } = testKey();
    await postSigned("/x?a=1", { n: 1 }, privateKey);

    const [url, init] = fetchMock.mock.calls[0]!;
    const headers = init.headers as Record<string, string>;
    expect(url).toBe("/api/x?a=1");
    expect(headers["x-request-audience"]).toBe("https://preview.example");
    const signedFor = (audience: string) =>
      schnorr.verify(
        hex.decode(headers["x-request-signature"]!),
        new TextEncoder().encode(
          canonicalSignedMessage({
            audience,
            method: "POST",
            path: "/api/x?a=1",
            ts: Number(headers["x-request-timestamp"]),
            nonce: headers["x-request-nonce"]!,
            bodySha256: bodySha256Hex(init.body as Uint8Array),
          })
        ),
        hex.decode(pubkey).slice(1)
      );
    expect(signedFor("https://preview.example")).toBe(true);
    expect(signedFor("https://pay.example")).toBe(false);
  });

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

describe("isConflict", () => {
  const refused = (status: number) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "No" }, { status }))
    );
    return postSigned("/x", {}, testKey().privateKey).catch((e: unknown) => e);
  };

  it("is true for the 409 postSigned throws, and for nothing else", async () => {
    expect(isConflict(await refused(409))).toBe(true);
    expect(isConflict(await refused(429))).toBe(false);
    expect(isConflict(await refused(503))).toBe(false);
    expect(isConflict(new TypeError("Failed to fetch"))).toBe(false);
  });
});
