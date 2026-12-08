// Compiles the payment covenant: the dispute contract first, then the entry contract that
// instantiates it (`new PaymentDisputed(...)` pins the child's codeHash). Paths resolve against
// this folder, so the script and the tests work from any working directory.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compile, type CompilerArtifact } from "@arkade-os/sdk/compiler";

const OPEN_SOURCE = "payment.ark";
const DISPUTED_SOURCE = "payment_disputed.ark";

const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));

export const CONTRACT_ARTIFACTS = {
  open: here("payment.artifact.json"),
  disputed: here("payment_disputed.artifact.json"),
} as const;

export async function compilePaymentContracts() {
  const disputedFiles = { [DISPUTED_SOURCE]: readFileSync(here(DISPUTED_SOURCE), "utf8") };
  const disputed = await compile(
    { entry: DISPUTED_SOURCE, files: disputedFiles },
    { debug: false }
  );
  const open = await compile(
    {
      entry: OPEN_SOURCE,
      files: { [OPEN_SOURCE]: readFileSync(here(OPEN_SOURCE), "utf8"), ...disputedFiles },
    },
    { debug: false, contracts: [disputed.artifact] }
  );
  return { open, disputed };
}

/** The artifact as committed: arkadec's key order, two-space indent, trailing newline. */
export const serializeArtifact = (artifact: CompilerArtifact) =>
  `${JSON.stringify(artifact, null, 2)}\n`;
