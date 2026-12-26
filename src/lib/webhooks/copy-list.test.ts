import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Merchants copy `verifyPaymentEvent` and `verifyPaymentCoin` by hand (there is no package): the
// lists in the docs must name every file those two import, directly or not.

const root = process.cwd();
const ENTRIES = ["src/lib/webhooks/sign.ts", "src/lib/webhooks/verify-coin.ts"];

function closure(entries: string[]): string[] {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(path.join(root, file), "utf8");
    for (const [, spec] of source.matchAll(/from "([^"]+)"/g)) {
      const base = spec.startsWith("@/")
        ? `src/${spec.slice(2)}`
        : spec.startsWith(".")
          ? path.posix.join(path.posix.dirname(file), spec)
          : null; // a package
      if (base === null) continue;
      const target = `${base}.ts`;
      expect(existsSync(path.join(root, target)), `${file} imports ${spec}`).toBe(true);
      visit(target);
    }
  };
  entries.forEach(visit);
  return [...seen].sort();
}

describe("the files a merchant copies", () => {
  it.each(["docs/merchant/webhooks.md", "content/docs/webhooks.mdx"])("are all in %s", (doc) => {
    const text = readFileSync(path.join(root, doc), "utf8").replaceAll("\r\n", "\n");
    const [, block] = text.match(/```text title="Files to copy"\n([\s\S]*?)```/) ?? [];
    expect(block, "the list").toBeDefined();
    expect(block.trim().split("\n").sort()).toEqual(closure(ENTRIES));
  });
});
