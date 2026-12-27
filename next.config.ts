import type { NextConfig } from "next";
import { createMDX } from "fumadocs-mdx/next";
import { OPERATOR_URL } from "./src/lib/ark/operator-url";
import { previousOrigins } from "./src/lib/auth/previous-origins";
import { LIGHTNING_ENABLED, LN_REGISTRY_URL } from "./src/lib/lightning/config";
import { securityHeaders } from "./src/lib/security-headers";

// Throws on a malformed NEXT_PUBLIC_PREVIOUS_ORIGINS, before it is inlined into the bundles.
previousOrigins();

const nextConfig: NextConfig = {
  // `pnpm e2e:happy` runs its own `next dev` next to a developer's (one dev server per distDir).
  distDir: process.env.NEXT_DIST_DIR || ".next",
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  headers: async () =>
    securityHeaders({
      operatorUrl: OPERATOR_URL,
      lightning: LIGHTNING_ENABLED,
      registryUrl: LN_REGISTRY_URL,
      dev: process.env.NODE_ENV === "development",
    }),
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

// Fumadocs MDX compiles the integration docs in `content/docs` (served at `/docs`); see
// `source.config.ts` and `src/lib/docs/source.ts`.
const withMDX = createMDX();

export default withMDX(nextConfig);
