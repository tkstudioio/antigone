import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { ROUTES, type HttpMethod } from "./routes";

// Walks `src/app/api/**/route.ts` and lists the HTTP methods each file exports, so the route
// inventory (`ROUTES`) can be checked against the code. Node only (scripts and tests).

const METHODS: readonly HttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** `src/app/api/pay/[id]/sync/route.ts` → `/api/pay/{id}/sync`; `[...x]` → `{...x}`. */
export function routeFileToPath(apiDir: string, file: string): string {
  const relative = path.relative(apiDir, path.dirname(file)).split(path.sep).join("/");
  const segments = relative
    .split("/")
    .filter(Boolean)
    .map((segment) => segment.replace(/^\[(.+)\]$/, "{$1}"));
  return ["/api", ...segments].join("/");
}

/**
 * The HTTP methods a route module exports: functions, consts, `export { x as GET }` and
 * `export const { GET } = …`.
 */
export function exportedMethods(source: string): HttpMethod[] {
  const found = new Set<HttpMethod>();
  for (const method of METHODS) {
    const declared = new RegExp(`export\\s+(?:async\\s+)?(?:function|const|let)\\s+${method}\\b`);
    const reexported = new RegExp(`export\\s*\\{[^}]*\\bas\\s+${method}\\b[^}]*\\}`);
    const destructured = new RegExp(`export\\s+const\\s*\\{[^}]*\\b${method}\\b[^}]*\\}`);
    if ([declared, reexported, destructured].some((pattern) => pattern.test(source))) {
      found.add(method);
    }
  }
  return METHODS.filter((method) => found.has(method));
}

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return routeFiles(full);
    return entry.name === "route.ts" ? [full] : [];
  });
}

export type RouteOnDisk = { path: string; method: HttpMethod; file: string };

export function scanApiRoutes(root: string): RouteOnDisk[] {
  const apiDir = path.join(root, "src", "app", "api");
  return routeFiles(apiDir)
    .flatMap((file) =>
      exportedMethods(readFileSync(file, "utf8")).map((method) => ({
        path: routeFileToPath(apiDir, file),
        method,
        file: path.relative(root, file).split(path.sep).join("/"),
      }))
    )
    .sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

/** Differences between the routes on disk and `ROUTES`; empty when they match. */
export function inventoryProblems(root: string): string[] {
  const key = (r: { path: string; method: string }) => `${r.method} ${r.path}`;
  const onDisk = new Set(scanApiRoutes(root).map(key));
  const listed = new Set(ROUTES.map(key));
  const problems: string[] = [];
  for (const route of onDisk) {
    if (!listed.has(route)) problems.push(`${route}: exported by a route file, missing in ROUTES`);
  }
  for (const route of listed) {
    if (!onDisk.has(route)) problems.push(`${route}: listed in ROUTES, no route file exports it`);
  }
  if (listed.size !== ROUTES.length) problems.push("ROUTES lists a route twice");
  return problems;
}
