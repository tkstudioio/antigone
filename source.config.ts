import { defineConfig } from "fumadocs-mdx/config";
import { remarkMdxMermaid } from "fumadocs-core/mdx-plugins/remark-mdx-mermaid";

// Fumadocs MDX global options for the integration docs (`content/docs`, served at `/docs`):
// ```mermaid code blocks become the <Mermaid /> component (src/components/docs/mermaid.tsx).
export default defineConfig({
  mdxOptions: {
    remarkPlugins: (plugins) => [remarkMdxMermaid, ...plugins],
  },
});
