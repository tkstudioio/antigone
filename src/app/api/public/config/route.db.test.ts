import { beforeAll, describe, expect, it } from "vitest";
import { paymentAccessToken } from "@/lib/crypto/payment-seal";
import { PAYMENT_ACCESS_HEADER } from "@/lib/link-pin";

let config: typeof import("@/app/api/public/config/route").GET;
let view: typeof import("@/app/api/pay/[id]/route").GET;
let offer: typeof import("@/app/api/pay/[id]/refund-offer/route").GET;

beforeAll(async () => {
  ({ GET: config } = await import("@/app/api/public/config/route"));
  ({ GET: view } = await import("@/app/api/pay/[id]/route"));
  ({ GET: offer } = await import("@/app/api/pay/[id]/refund-offer/route"));
});

const request = (path: string, ip: string) =>
  new Request(`http://localhost${path}`, {
    headers: { "x-real-ip": ip, [PAYMENT_ACCESS_HEADER]: paymentAccessToken(ID) },
  });
const ID = "pay_" + "0".repeat(32);
const params = { params: Promise.resolve({ id: ID }) };

describe("public GETs", () => {
  it("lets the CDN share the public config briefly, and limits each client", async () => {
    const first = await config(request("/api/public/config", "192.0.2.10"));
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe(
      "public, max-age=0, s-maxage=60, stale-while-revalidate=60"
    );
    for (let i = 1; i < 120; i++) await config(request("/api/public/config", "192.0.2.10"));
    const over = await config(request("/api/public/config", "192.0.2.10"));
    expect(over.status).toBe(429);
    expect(over.headers.get("cache-control")).toBeNull();
    expect((await config(request("/api/public/config", "192.0.2.11"))).status).toBe(200);
  });

  it("limits the pay view and the refund offer per client", async () => {
    for (let i = 0; i < 240; i++) {
      expect((await view(request("/api/pay/x", "192.0.2.20"), params)).status).toBe(404);
    }
    expect((await view(request("/api/pay/x", "192.0.2.20"), params)).status).toBe(429);
    for (let i = 0; i < 60; i++) {
      expect((await offer(request("/api/pay/x", "192.0.2.21"), params)).status).toBe(404);
    }
    expect((await offer(request("/api/pay/x", "192.0.2.21"), params)).status).toBe(429);
  }, 30_000);
});
