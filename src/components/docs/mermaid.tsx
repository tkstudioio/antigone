"use client";

import { use, useId, useSyncExternalStore } from "react";
import { useTheme } from "next-themes";

// Renders a ```mermaid block of the docs (turned into <Mermaid chart="…" /> by `remarkMdxMermaid`,
// source.config.ts) in the browser. Mermaid is loaded only on pages that have a diagram.

const cache = new Map<string, Promise<unknown>>();

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  let promise = cache.get(key) as Promise<T> | undefined;
  if (!promise) {
    promise = load();
    cache.set(key, promise);
  }
  return promise;
}

const subscribe = () => () => {};

export function Mermaid({ chart }: { chart: string }) {
  // Client only: mermaid measures text in the DOM.
  const mounted = useSyncExternalStore(
    subscribe,
    () => true,
    () => false
  );
  if (!mounted) return null;
  return <MermaidDiagram chart={chart} />;
}

function MermaidDiagram({ chart }: { chart: string }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const { resolvedTheme } = useTheme();
  const theme = resolvedTheme === "dark" ? "dark" : "default";
  const { default: mermaid } = use(cached("mermaid", () => import("mermaid")));
  const { svg } = use(
    cached(`${theme}:${chart}`, () => {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme,
        fontFamily: "inherit",
      });
      return mermaid.render(`mermaid-${id}`, chart);
    })
  );
  return (
    <div
      className="my-6 flex justify-center overflow-x-auto [&_svg]:max-w-full"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
