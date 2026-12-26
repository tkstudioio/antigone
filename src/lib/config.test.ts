import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayNotConfiguredError, appUrl, nextAuthSecret } from "./config";

afterEach(() => vi.unstubAllEnvs());

describe("appUrl", () => {
  it("is APP_URL without a trailing slash", () => {
    vi.stubEnv("APP_URL", "https://pay.example/");
    expect(appUrl()).toBe("https://pay.example");
  });

  it("defaults to the dev server outside production", () => {
    vi.stubEnv("APP_URL", "");
    vi.stubEnv("NODE_ENV", "development");
    expect(appUrl()).toBe("http://localhost:3000");
  });

  it("refuses to make localhost checkout links in production", () => {
    vi.stubEnv("APP_URL", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(() => appUrl()).toThrow(GatewayNotConfiguredError);
  });
});

describe("nextAuthSecret", () => {
  it("returns a secret of 32 characters or more", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXTAUTH_SECRET", "s".repeat(32));
    expect(nextAuthSecret()).toBe("s".repeat(32));
  });

  it("refuses a missing or short secret in production, without echoing it", () => {
    vi.stubEnv("NODE_ENV", "production");
    for (const weak of ["", "weak-value".padEnd(31, "x")]) {
      vi.stubEnv("NEXTAUTH_SECRET", weak);
      expect(() => nextAuthSecret()).toThrow(GatewayNotConfiguredError);
    }
    expect(() => nextAuthSecret()).not.toThrow("weak-value");
  });

  it("is null for a short secret outside production", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXTAUTH_SECRET", "short");
    expect(nextAuthSecret()).toBeNull();
  });
});

describe("gatewayTiming", () => {
  it("publishes the pay window, default 10 minutes", async () => {
    const { gatewayTiming } = await import("./config");
    expect(gatewayTiming().payWindowSec).toBe(600);
  });
});
