// Compiles contracts/payment.ark (and the PaymentDisputed child it imports) and writes both
// artifacts exactly as the compiler produced them. Prints every diagnostic; exits non-zero on errors.
//
// Before changing a contract, copy the committed artifacts to contracts/archive/<next label>/
// (see contracts/README.md): payments registered on them keep that version.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { CompileError, type CompilerArtifact, type Diagnostic } from "@arkade-os/sdk/compiler";
import {
  CONTRACT_ARTIFACTS,
  GENERATED_ARCHIVE,
  GENERATED_ARTIFACTS,
  compilePaymentContracts,
  readArchive,
  renderGeneratedArchive,
  renderGeneratedArtifacts,
  serializeArtifact,
} from "../contracts/compile";

const print = (diagnostics: Diagnostic[]) => {
  for (const d of diagnostics) {
    const at = d.start ? `:${d.start.line}:${d.start.column}` : "";
    console.log(`${d.severity}${d.code ? `[${d.code}]` : ""} ${d.file}${at}: ${d.message}`);
  }
};

/**
 * The artifact's text. `updatedAt` is the only field a recompile changes; when the committed file
 * is the same apart from it, keep the committed bytes so an unchanged contract stays unchanged.
 */
function textOf(path: string, artifact: CompilerArtifact): string {
  if (existsSync(path)) {
    const committed = readFileSync(path, "utf8");
    try {
      const { updatedAt } = JSON.parse(committed) as { updatedAt?: string };
      if (updatedAt && serializeArtifact({ ...artifact, updatedAt }) === committed)
        return committed;
    } catch {
      // not valid JSON: write the fresh text
    }
  }
  return serializeArtifact(artifact);
}

async function main() {
  try {
    const { open, disputed } = await compilePaymentContracts();
    print([...disputed.diagnostics, ...open.diagnostics]);
    const disputedText = textOf(CONTRACT_ARTIFACTS.disputed, disputed.artifact);
    const openText = textOf(CONTRACT_ARTIFACTS.open, open.artifact);
    writeFileSync(CONTRACT_ARTIFACTS.disputed, disputedText);
    writeFileSync(CONTRACT_ARTIFACTS.open, openText);
    writeFileSync(GENERATED_ARTIFACTS, renderGeneratedArtifacts(openText, disputedText));
    writeFileSync(GENERATED_ARCHIVE, renderGeneratedArchive(readArchive()));
    console.log(`wrote ${CONTRACT_ARTIFACTS.disputed} (${disputed.artifact.codeHash})`);
    console.log(`wrote ${CONTRACT_ARTIFACTS.open} (${open.artifact.codeHash})`);
  } catch (error) {
    if (!(error instanceof CompileError)) throw error;
    print(error.diagnostics);
    process.exit(1);
  }
}

main();
