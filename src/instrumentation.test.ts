import { afterEach, describe, expect, it, vi } from "vitest";
import { register } from "./instrumentation";

afterEach(() => vi.unstubAllEnvs());

describe("register", () => {
  it("refuses to start a production server with a weak NEXTAUTH_SECRET", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXTAUTH_SECRET", "short");
    expect(() => register()).toThrow("NEXTAUTH_SECRET");
  });
});
