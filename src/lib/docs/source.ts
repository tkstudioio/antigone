import "server-only";

import { defineDocs } from "fumadocs-mdx/macro";
import { loader } from "fumadocs-core/source";
import type { Document } from "fumadocs-openapi";
import { createOpenAPI } from "fumadocs-openapi/server";
import openapiDocument from "../../../public/openapi.json";

// The integration docs served at `/docs`: the MDX guides of `content/docs` plus one page per
// operation and webhook of the generated OpenAPI document (`public/openapi.json`,
// `pnpm docs:openapi`), under `/docs/api/…`.

// Imported (bundled) rather than read from disk at runtime, so a serverless function never needs
// the file next to it.
export const openapi = createOpenAPI({
  input: { "antigone-pay": openapiDocument as unknown as Document },
});

const guides = defineDocs({ dir: "content/docs" });

export const source = loader({
  baseUrl: "/docs",
  source: {
    guides: guides.toFumadocsSource(),
    openapi: await openapi.staticSource({ baseDir: "api", per: "operation", groupBy: "tag" }),
  },
  plugins: [openapi.loaderPlugin()],
});
