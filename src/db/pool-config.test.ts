import { describe, expect, it } from "vitest";
import { POOL_DEFAULTS, poolSettings } from "./pool-config";

describe("poolSettings", () => {
  it("bounds the pool and the waits, with no startup parameter by default", () => {
    expect(poolSettings({})).toEqual(POOL_DEFAULTS);
    expect(poolSettings({})).not.toHaveProperty("statement_timeout");
  });

  it("reads the environment and ignores what is not a positive integer", () => {
    expect(
      poolSettings({
        DATABASE_POOL_MAX: "3",
        DATABASE_CONNECT_TIMEOUT_MS: "-1",
        DATABASE_QUERY_TIMEOUT_MS: "abc",
        DATABASE_IDLE_TIMEOUT_MS: "5000",
        DATABASE_STATEMENT_TIMEOUT_MS: "12000",
      })
    ).toEqual({ ...POOL_DEFAULTS, max: 3, idleTimeoutMillis: 5000, statement_timeout: 12000 });
  });
});
