// Compiles contracts/payment.ark (and the PaymentDisputed child it imports) and writes both
// artifacts exactly as the compiler produced them. Prints every diagnostic; exits non-zero on errors.
import { writeFileSync } from "node:fs";
import { CompileError, type Diagnostic } from "@arkade-os/sdk/compiler";
import {
  CONTRACT_ARTIFACTS,
  compilePaymentContracts,
  serializeArtifact,
} from "../contracts/compile";

const print = (diagnostics: Diagnostic[]) => {
  for (const d of diagnostics) {
    const at = d.start ? `:${d.start.line}:${d.start.column}` : "";
    console.log(`${d.severity}${d.code ? `[${d.code}]` : ""} ${d.file}${at}: ${d.message}`);
  }
};

async function main() {
  try {
    const { open, disputed } = await compilePaymentContracts();
    print([...disputed.diagnostics, ...open.diagnostics]);
    writeFileSync(CONTRACT_ARTIFACTS.disputed, serializeArtifact(disputed.artifact));
    writeFileSync(CONTRACT_ARTIFACTS.open, serializeArtifact(open.artifact));
    console.log(`wrote ${CONTRACT_ARTIFACTS.disputed} (${disputed.artifact.codeHash})`);
    console.log(`wrote ${CONTRACT_ARTIFACTS.open} (${open.artifact.codeHash})`);
  } catch (error) {
    if (!(error instanceof CompileError)) throw error;
    print(error.diagnostics);
    process.exit(1);
  }
}

main();
