import { afterEach, describe, expect, it, vi } from "vitest";
import { clientIp, ipBucket } from "./client-ip";

const from = (headers: Record<string, string>) =>
  clientIp(new Request("http://localhost/x", { headers }));

afterEach(() => vi.unstubAllEnvs());

describe("clientIp", () => {
  it("on Vercel takes the platform header over anything a proxy or client wrote", () => {
    vi.stubEnv("VERCEL", "1");
    expect(
      from({
        "x-vercel-forwarded-for": "203.0.113.7",
        "x-real-ip": "203.0.113.8",
        "x-forwarded-for": "10.0.0.1",
      })
    ).toBe("203.0.113.7");
  });

  it("elsewhere ignores the Vercel header, which the client could set", () => {
    vi.stubEnv("VERCEL", "");
    expect(from({ "x-vercel-forwarded-for": "10.9.9.9", "x-real-ip": "203.0.113.8" })).toBe(
      "203.0.113.8"
    );
  });

  it("takes the last forwarded hop, not the one the client sent", () => {
    vi.stubEnv("VERCEL", "");
    expect(from({ "x-forwarded-for": "1.2.3.4, 203.0.113.9" })).toBe("203.0.113.9");
  });

  it("is empty without a proxy header", () => {
    expect(from({})).toBe("");
  });
});

describe("ipBucket", () => {
  it("groups an IPv6 address by its /64", () => {
    expect(ipBucket("2001:db8:1:2:aaaa::1")).toBe(ipBucket("2001:DB8:0001:0002:ffff:1:2:3"));
    expect(ipBucket("2001:db8:1:3::1")).not.toBe(ipBucket("2001:db8:1:2::1"));
    expect(ipBucket("::1")).toBe("0:0:0:0::/64");
  });

  it("keeps IPv4, mapped or not, and bounds the length", () => {
    expect(ipBucket("198.51.100.4")).toBe("198.51.100.4");
    expect(ipBucket("::ffff:198.51.100.4")).toBe("198.51.100.4");
    expect(ipBucket("x".repeat(500))).toHaveLength(64);
  });
});
