import type { NextConfig } from "next";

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

export default nextConfig;
