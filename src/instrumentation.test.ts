import { afterEach, describe, expect, it, vi } from "vitest";
import { register } from "./instrumentation";

afterEach(() => vi.unstubAllEnvs());

describe("register", () => {
  it("refuses to start a production server with a weak NEXTAUTH_SECRET", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXTAUTH_SECRET", "short");
    await expect(register()).rejects.toThrow("NEXTAUTH_SECRET");
  });

  it("refuses to start one without a usable AT_REST_KEY", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("NEXTAUTH_SECRET", "x".repeat(32));
    vi.stubEnv("AT_REST_KEY", "");
    await expect(register()).rejects.toThrow("AT_REST_KEY");
    vi.stubEnv("AT_REST_KEY", Buffer.alloc(32, 7).toString("base64"));
    await expect(register()).resolves.toBeUndefined();
  });
});
