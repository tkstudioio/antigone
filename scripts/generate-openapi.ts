// `pnpm docs:openapi` writes the OpenAPI 3.1 document of the integrator-facing API to
// `public/openapi.json` (served at `/openapi.json`, rendered under `/docs/api`).
// `pnpm docs:openapi --check` writes nothing and fails when the committed file is stale or when a
// route file under `src/app/api` is missing from the route inventory (`src/lib/openapi/routes.ts`).
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildOpenApiDocument } from "@/lib/openapi/document";
import { inventoryProblems } from "@/lib/openapi/inventory";

const root = process.cwd();
const target = path.join(root, "public", "openapi.json");
const check = process.argv.includes("--check");

const problems = inventoryProblems(root);
if (problems.length > 0) {
  console.error("Route inventory out of date (src/lib/openapi/routes.ts):");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

const document = buildOpenApiDocument();
const output = `${JSON.stringify(document, null, 2)}\n`;
if (check) {
  // Compared as JSON values, so line endings or a formatter never make it stale.
  let current: unknown = null;
  try {
    current = JSON.parse(readFileSync(target, "utf8"));
  } catch {
    // Missing or unreadable: stale.
  }
  if (JSON.stringify(current) !== JSON.stringify(document)) {
    console.error("public/openapi.json is stale: run `pnpm docs:openapi`.");
    process.exit(1);
  }
  console.log("public/openapi.json and the route inventory are up to date.");
} else {
  writeFileSync(target, output);
  console.log(`Wrote ${path.relative(root, target)}.`);
}
