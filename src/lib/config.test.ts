import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayNotConfiguredError, appUrl } from "./config";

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

describe("gatewayTiming", () => {
  it("publishes the pay window, default 10 minutes", async () => {
    const { gatewayTiming } = await import("./config");
    expect(gatewayTiming().payWindowSec).toBe(600);
  });
});
