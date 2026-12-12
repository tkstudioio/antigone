import type { NextConfig } from "next";
import { createMDX } from "fumadocs-mdx/next";

const nextConfig: NextConfig = {
  // `pnpm e2e:happy` runs its own `next dev` next to a developer's (one dev server per distDir).
  distDir: process.env.NEXT_DIST_DIR || ".next",
  cacheComponents: true,
  partialPrefetching: true,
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
