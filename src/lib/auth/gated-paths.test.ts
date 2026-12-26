import { describe, expect, it } from "vitest";

import { config } from "@/proxy";
import { GATED_PREFIXES, isGatedPath } from "./gated-paths";

describe("gated paths", () => {
  it("are the pages the proxy gates", () => {
    const pages = config.matcher.filter((m) => m !== "/api/:path*");
    expect(GATED_PREFIXES.map((p) => `${p}/:path*`).sort()).toEqual([...pages].sort());
  });

  it.each(["/dashboard", "/payments/pay_1", "/admin/disputes/x"])("%s is gated", (path) =>
    expect(isGatedPath(path)).toBe(true)
  );
  it.each(["/", "/login", "/pay/pay_1", "/docs/webhooks", "/walletx"])("%s is public", (path) =>
    expect(isGatedPath(path)).toBe(false)
  );
});
