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

  it("keeps every window inside the bounds browsers enforce", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("DISPUTE_WINDOW_DAYS", "0.001");
    vi.stubEnv("ARBITRATION_DAYS", "1000");
    vi.stubEnv("RENEW_WINDOW_HOURS", "0.1");
    vi.stubEnv("PAY_WINDOW_MINUTES", "100000");
    vi.resetModules();
    const { gatewayTiming } = await import("./config");
    expect(gatewayTiming()).toEqual({
      disputeWindowSec: 86_400,
      arbitrationSec: 14 * 86_400,
      renewalWindowSec: 12 * 3_600,
      payWindowSec: 3_600,
    });
    expect(error).toHaveBeenCalledTimes(4);
    error.mockRestore();
  });

  it("lets the e2e scripts shorten them, never in production", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("DISPUTE_WINDOW_DAYS", String(240 / 86_400));
    vi.stubEnv("NEXT_PUBLIC_ALLOW_TEST_TIMING", "true");
    vi.stubEnv("NODE_ENV", "development");
    vi.resetModules();
    expect((await import("./config")).gatewayTiming().disputeWindowSec).toBe(240);
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    expect((await import("./config")).gatewayTiming().disputeWindowSec).toBe(86_400);
    error.mockRestore();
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
