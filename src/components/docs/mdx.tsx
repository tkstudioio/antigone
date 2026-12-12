import type { MDXComponents } from "mdx/types";
import defaultMdxComponents from "fumadocs-ui/mdx";
import { Step, Steps } from "fumadocs-ui/components/steps";
import { Tab, Tabs } from "fumadocs-ui/components/tabs";
import { Mermaid } from "@/components/docs/mermaid";
import { RouteInventory } from "@/components/docs/route-inventory";

/** The components the docs' MDX pages can use. */
export function getMDXComponents(components?: MDXComponents): MDXComponents {
  return {
    ...defaultMdxComponents,
    Mermaid,
    RouteInventory,
    Step,
    Steps,
    Tab,
    Tabs,
    ...components,
  };
}
