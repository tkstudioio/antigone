import { Eyebrow } from "./section";

/** Code on the dark palette, in both themes; long lines scroll inside it. */
export function CodeBlock({ label, code }: { label: string; code: string }) {
  return (
    <figure className="dark min-w-0 overflow-hidden rounded-xl border bg-background text-foreground">
      <figcaption className="border-b border-dashed px-4 py-2">
        <Eyebrow>{label}</Eyebrow>
      </figcaption>
      <pre className="overflow-x-auto p-4 font-mono text-xs leading-6">
        <code>{code}</code>
      </pre>
    </figure>
  );
}
