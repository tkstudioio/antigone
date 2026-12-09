import "server-only";

import { readFileSync } from "node:fs";
import { join } from "node:path";

// The compiler's output, read as text and never re-serialized: key order and bytes are the
// compiler's. A payment stores these texts, which freezes the contract version it runs on.
let cached: { artifact: string; disputedArtifact: string } | undefined;

export function readContractArtifacts(): { artifact: string; disputedArtifact: string } {
  cached ??= {
    artifact: readFileSync(join(process.cwd(), "contracts", "payment.artifact.json"), "utf8"),
    disputedArtifact: readFileSync(
      join(process.cwd(), "contracts", "payment_disputed.artifact.json"),
      "utf8"
    ),
  };
  return cached;
}
