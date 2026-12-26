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

describe("payment creation limits", () => {
  it("default to the named constants and are overridable by env", async () => {
    vi.resetModules();
    const defaults = await import("./config");
    expect(defaults.config).toMatchObject({
      apiPaymentsPerMinute: defaults.DEFAULT_API_PAYMENTS_PER_MINUTE,
      dashboardPaymentsPerMinute: defaults.DEFAULT_DASHBOARD_PAYMENTS_PER_MINUTE,
      maxOpenPayments: defaults.DEFAULT_MAX_OPEN_PAYMENTS,
    });
    vi.stubEnv("API_PAYMENTS_PER_MINUTE", "7");
    vi.stubEnv("DASHBOARD_PAYMENTS_PER_MINUTE", "8");
    vi.stubEnv("MAX_OPEN_PAYMENTS", "9");
    vi.resetModules();
    expect((await import("./config")).config).toMatchObject({
      apiPaymentsPerMinute: 7,
      dashboardPaymentsPerMinute: 8,
      maxOpenPayments: 9,
    });
  });
});
