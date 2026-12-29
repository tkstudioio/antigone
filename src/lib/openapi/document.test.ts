import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildOpenApiDocument } from "./document";
import { exportedMethods, inventoryProblems, routeFileToPath } from "./inventory";
import { ROUTES } from "./routes";

const root = process.cwd();

describe("API reference", () => {
  it("lists every route file of src/app/api in the route inventory", () => {
    expect(inventoryProblems(root)).toEqual([]);
  });

  it("matches the committed public/openapi.json (run `pnpm docs:openapi`)", () => {
    const committed = JSON.parse(readFileSync(path.join(root, "public", "openapi.json"), "utf8"));
    expect(committed).toEqual(JSON.parse(JSON.stringify(buildOpenApiDocument())));
  });

  it("documents exactly the routes the inventory marks as OpenAPI", () => {
    const document = buildOpenApiDocument() as { paths: Record<string, Record<string, unknown>> };
    const documented = Object.entries(document.paths)
      .flatMap(([route, methods]) => Object.keys(methods).map((m) => `${m.toUpperCase()} ${route}`))
      .sort();
    const marked = ROUTES.filter((r) => r.openapi)
      .map((r) => `${r.method} ${r.path}`)
      .sort();
    expect(documented).toEqual(marked);
  });
});

describe("route scanning", () => {
  it("reads declared, const and re-exported handlers", () => {
    expect(exportedMethods("export async function GET() {}\nexport const POST = handle;")).toEqual([
      "GET",
      "POST",
    ]);
    expect(exportedMethods("export { handler as GET, handler as POST };")).toEqual(["GET", "POST"]);
    expect(exportedMethods("export const { GET } = createFromSource(source);")).toEqual(["GET"]);
    expect(exportedMethods("export const maxDuration = 60;")).toEqual([]);
  });

  it("maps dynamic segments to OpenAPI style", () => {
    const api = path.join("x", "src", "app", "api");
    expect(routeFileToPath(api, path.join(api, "pay", "[id]", "sync", "route.ts"))).toBe(
      "/api/pay/{id}/sync"
    );
    expect(routeFileToPath(api, path.join(api, "auth", "[...nextauth]", "route.ts"))).toBe(
      "/api/auth/{...nextauth}"
    );
  });
});

describe("prices in a currency, not published yet", () => {
  type Schema = { properties: Record<string, unknown>; required: string[] };
  const document = buildOpenApiDocument() as unknown as {
    paths: Record<
      string,
      { post: { requestBody: { content: Record<string, { schema: Schema }> } } }
    >;
    components: { schemas: Record<string, Schema> };
  };

  it("the create body has no price and still requires amount", () => {
    const body = document.paths["/api/v1/payments"].post.requestBody.content["application/json"];
    expect(body.schema.properties).not.toHaveProperty("price");
    expect(body.schema.required).toEqual(["amount", "successUrl", "cancelUrl"]);
  });

  it("the payment's price and rate are only null", () => {
    const { properties } = document.components.schemas.Payment;
    for (const field of ["price", "rate"]) {
      expect(properties[field]).toEqual({ type: "null", description: "Reserved: always null." });
    }
  });
});
