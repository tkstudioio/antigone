import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { ARCHIVED_CONTRACTS } from "../../../contracts/archive.generated";
import { readContractArtifacts } from "./artifacts";

// NO server-only import: browsers use the registry too. Every payment pins the compiler artifacts
// it was created with, so a contract change must not break the payments already registered. This
// registry holds the artifacts of EVERY released contract version, bundled in the app; a browser
// finds a payment's artifacts here by its version hash and never takes artifacts from the server
// (an unknown version is blocked, not derived).

/**
 * The version of a payment's contract: `sha256(sha256(artifact) ‖ sha256(disputedArtifact))`, hex,
 * over the compiler's artifact texts (both contracts shape the address).
 */
export function contractVersionOf(artifact: string, disputedArtifact: string): string {
  return bytesToHex(
    sha256(concatBytes(sha256(utf8ToBytes(artifact)), sha256(utf8ToBytes(disputedArtifact))))
  );
}

/** The artifact texts a payment's contract is derived and spent with. */
export type ContractArtifacts = { artifact: string; disputedArtifact: string };

export type ContractVersion = ContractArtifacts & {
  /** `contractVersionOf` of the two texts. */
  id: string;
  /** `v1`, `v2`, ... for an archived version; `current` for the one new payments use. */
  label: string;
  /**
   * `release` is signed by the buyer and the operator alone: the buyer's browser submits it. When
   * false it needs the merchant too (the buyer presigns, the merchant co-signs).
   */
  buyerOnlyRelease: boolean;
};

/**
 * `release` of every ARCHIVED version, by label. Archiving the current artifacts
 * (`contracts/archive/<label>/`) needs an entry here: a test fails otherwise.
 */
export const ARCHIVED_BUYER_ONLY_RELEASE: Record<string, boolean> = {
  // The first contract: release = merchant + buyer + operator.
  v1: false,
};

/** What the current sources compile to: the only version a new payment is created with. */
export const CURRENT_VERSION: ContractVersion = (() => {
  const texts = readContractArtifacts();
  return {
    ...texts,
    id: contractVersionOf(texts.artifact, texts.disputedArtifact),
    label: "current",
    buyerOnlyRelease: true,
  };
})();

/** Every known version, the archived ones (oldest first) then the current one. */
export const CONTRACT_VERSIONS: readonly ContractVersion[] = [
  ...ARCHIVED_CONTRACTS.map((v) => ({
    artifact: v.artifact,
    disputedArtifact: v.disputedArtifact,
    id: contractVersionOf(v.artifact, v.disputedArtifact),
    label: v.label,
    buyerOnlyRelease: ARCHIVED_BUYER_ONLY_RELEASE[v.label] ?? false,
  })),
  CURRENT_VERSION,
];

/** The known version with this id (`contractVersionOf`), or null: unknown versions are blocked. */
export function findContractVersion(id: string | null | undefined): ContractVersion | null {
  if (!id) return null;
  return CONTRACT_VERSIONS.find((v) => v.id === id.toLowerCase()) ?? null;
}

/** The known version whose artifact texts are these (a payment's stored columns), or null. */
export function findContractVersionOfTexts(
  artifact: string,
  disputedArtifact: string
): ContractVersion | null {
  return findContractVersion(contractVersionOf(artifact, disputedArtifact));
}
