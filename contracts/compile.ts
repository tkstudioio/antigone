// Compiles the payment covenant: the dispute contract first, then the entry contract that
// instantiates it (`new PaymentDisputed(...)` pins the child's codeHash). Paths are relative to the
// repository root, where `pnpm contract:compile` and vitest run.
import { readFileSync } from "node:fs";
import { compile, type CompilerArtifact } from "@arkade-os/sdk/compiler";

export const CONTRACT_SOURCES = {
  open: "contracts/payment.ark",
  disputed: "contracts/payment_disputed.ark",
} as const;

export const CONTRACT_ARTIFACTS = {
  open: "contracts/payment.artifact.json",
  disputed: "contracts/payment_disputed.artifact.json",
} as const;

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export async function compilePaymentContracts() {
  const disputedFiles = {
    [fileName(CONTRACT_SOURCES.disputed)]: readFileSync(CONTRACT_SOURCES.disputed, "utf8"),
  };
  const disputed = await compile(
    { entry: fileName(CONTRACT_SOURCES.disputed), files: disputedFiles },
    { debug: false }
  );
  const open = await compile(
    {
      entry: fileName(CONTRACT_SOURCES.open),
      files: {
        [fileName(CONTRACT_SOURCES.open)]: readFileSync(CONTRACT_SOURCES.open, "utf8"),
        ...disputedFiles,
      },
    },
    { debug: false, contracts: [disputed.artifact] }
  );
  return { open, disputed };
}

/** The artifact as committed: arkadec's key order, two-space indent, trailing newline. */
export const serializeArtifact = (artifact: CompilerArtifact) =>
  `${JSON.stringify(artifact, null, 2)}\n`;
