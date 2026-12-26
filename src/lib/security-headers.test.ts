import { describe, expect, it } from "vitest";

import { securityHeaders, type SecurityHeadersInput } from "./security-headers";

const PROD: SecurityHeadersInput = {
  operatorUrl: "https://operator.example/",
  lightning: false,
  dev: false,
};

/** The headers Next sends for `path`: every matching rule, a later one overriding the same key. */
function headersFor(path: string, input: SecurityHeadersInput = PROD) {
  const sent: Record<string, string> = {};
  for (const rule of securityHeaders(input)) {
    const prefix = rule.source.replace(/\/:path\*$/, "");
    if (path !== prefix && !path.startsWith(`${prefix}/`)) continue;
    for (const { key, value } of rule.headers) sent[key] = value;
  }
  return sent;
}

function directives(policy: string): Record<string, string[]> {
  return Object.fromEntries(
    policy.split(";").map((part) => {
      const [name, ...values] = part.trim().split(/\s+/);
      return [name, values];
    })
  );
}

const enforced = (input?: SecurityHeadersInput) =>
  directives(headersFor("/dashboard", input)["Content-Security-Policy"]);
const reported = (input?: SecurityHeadersInput) =>
  directives(headersFor("/dashboard", input)["Content-Security-Policy-Report-Only"]);

describe("enforced policy", () => {
  it("closes framing, plugins, base and forms", () => {
    expect(enforced()).toMatchObject({
      "default-src": ["'self'"],
      "object-src": ["'none'"],
      "base-uri": ["'self'"],
      "form-action": ["'self'"],
      "frame-ancestors": ["'none'"],
    });
  });

  it("runs scripts from this origin only, with no eval and no inline event handlers", () => {
    expect(enforced()["script-src"]).toEqual(["'self'", "'unsafe-inline'"]);
    expect(enforced()["script-src-attr"]).toEqual(["'none'"]);
  });

  it("connects only to the app, the operator and the block explorer", () => {
    expect(enforced()["connect-src"]).toEqual([
      "'self'",
      "https://operator.example",
      "https://mempool.mutinynet.arkade.sh",
      "wss://mempool.mutinynet.arkade.sh",
    ]);
  });

  it("opens connect-src for Lightning addresses and relays only when Lightning is on", () => {
    const sources = enforced({ ...PROD, lightning: true })["connect-src"];
    expect(sources).toEqual(expect.arrayContaining(["https://operator.example", "https:", "wss:"]));
  });

  it("allows eval and the dev server's socket in development only", () => {
    const dev = enforced({ ...PROD, dev: true });
    expect(dev["script-src"]).toContain("'unsafe-eval'");
    expect(dev["connect-src"]).toContain("ws:");
  });

  it("refuses an operator URL that is not one", () => {
    expect(() => securityHeaders({ ...PROD, operatorUrl: "operator; script-src *" })).toThrow();
  });
});

describe("report-only policy", () => {
  it("reports inline scripts", () => {
    expect(reported()["script-src"]).toEqual(["'self'"]);
  });

  it("pins the Lightning origins the enforced policy cannot", () => {
    const sources = reported({
      ...PROD,
      lightning: true,
      registryUrl: "https://registry.example/mutinynet.json",
    })["connect-src"];
    expect(sources).toEqual(
      expect.arrayContaining(["https://registry.example", "wss://nostr.arkade.sh"])
    );
    expect(sources).not.toContain("https:");
    expect(sources).not.toContain("wss:");
    expect(sources).not.toContain("https://arkade-os.github.io");
  });

  it("is not sent in development", () => {
    expect(headersFor("/", { ...PROD, dev: true })).not.toHaveProperty(
      "Content-Security-Policy-Report-Only"
    );
  });
});

describe("other headers", () => {
  it.each(["/", "/dashboard", "/api/public/config", "/pay/pay_1"])("covers %s", (path) => {
    expect(headersFor(path)).toMatchObject({
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Strict-Transport-Security": "max-age=63072000",
    });
  });

  it("keeps the payment link out of the Referer", () => {
    expect(headersFor("/pay/pay_1")["Referrer-Policy"]).toBe("no-referrer");
    expect(headersFor("/")["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(headersFor("/payments/pay_1")["Referrer-Policy"]).toBe(
      "strict-origin-when-cross-origin"
    );
  });

  it("allows the camera (receipt code scanner) and nothing else", () => {
    const policy = headersFor("/pay/pay_1")["Permissions-Policy"].split(", ");
    expect(policy).toContain("camera=(self)");
    expect(policy.filter((p) => !p.endsWith("=()"))).toEqual(["camera=(self)"]);
  });

  it("does not pin HTTPS from a development server", () => {
    expect(headersFor("/", { ...PROD, dev: true })).not.toHaveProperty("Strict-Transport-Security");
  });
});
