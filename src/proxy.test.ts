import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { proxy } from "./proxy";

const post = (path: string) =>
  proxy(new NextRequest(`http://localhost${path}`, { method: "POST" }));

describe("proxy: unsigned API requests", () => {
  it("lets the public sync of one payment through unsigned", async () => {
    const res = await post("/api/pay/pay_0123/sync");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("still requires a signature on the other payment routes", async () => {
    expect((await post("/api/pay/pay_0123/contract")).status).toBe(401);
    expect((await post("/api/pay/pay_0123/sync/more")).status).toBe(401);
    expect((await post("/api/pay/a/b/sync")).status).toBe(401);
  });
});
