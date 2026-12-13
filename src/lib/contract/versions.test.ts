import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ARCHIVED_BUYER_ONLY_RELEASE,
  CONTRACT_VERSIONS,
  CURRENT_VERSION,
  contractVersionOf,
  findContractVersion,
  findContractVersionOfTexts,
} from "./versions";

describe("contract versions registry", () => {
  it("has the current artifacts last, under the hash of their two texts", () => {
    expect(CONTRACT_VERSIONS.at(-1)).toBe(CURRENT_VERSION);
    expect(CURRENT_VERSION.id).toBe(
      contractVersionOf(
        readFileSync("contracts/payment.artifact.json", "utf8"),
        readFileSync("contracts/payment_disputed.artifact.json", "utf8")
      )
    );
    expect(CURRENT_VERSION.buyerOnlyRelease).toBe(true);
  });

  it("holds the first version (release = merchant + buyer + operator)", () => {
    const v1 = CONTRACT_VERSIONS.find((v) => v.label === "v1")!;
    expect(v1.buyerOnlyRelease).toBe(false);
    expect(v1.id).not.toBe(CURRENT_VERSION.id);
  });

  it("never lists two versions with the same id or the same label", () => {
    expect(new Set(CONTRACT_VERSIONS.map((v) => v.id)).size).toBe(CONTRACT_VERSIONS.length);
    expect(new Set(CONTRACT_VERSIONS.map((v) => v.label)).size).toBe(CONTRACT_VERSIONS.length);
  });

  it("states the release rule of every archived version (add it when you archive one)", () => {
    for (const v of CONTRACT_VERSIONS.filter((x) => x !== CURRENT_VERSION)) {
      expect(Object.keys(ARCHIVED_BUYER_ONLY_RELEASE), v.label).toContain(v.label);
    }
  });

  it("every version is two parsable compiler artifacts", () => {
    for (const v of CONTRACT_VERSIONS) {
      expect(JSON.parse(v.artifact).contractName).toBe("PaymentOpen");
      expect(JSON.parse(v.disputedArtifact).contractName).toBe("PaymentDisputed");
    }
  });

  it("finds a version by its id, and refuses anything else", () => {
    for (const v of CONTRACT_VERSIONS) expect(findContractVersion(v.id)).toBe(v);
    expect(findContractVersion(CURRENT_VERSION.id.toUpperCase())).toBe(CURRENT_VERSION);
    expect(findContractVersion("00".repeat(32))).toBeNull();
    expect(findContractVersion("")).toBeNull();
    expect(findContractVersion(null)).toBeNull();
    expect(findContractVersion(undefined)).toBeNull();
  });

  it("finds a version by a payment's stored artifact texts", () => {
    for (const v of CONTRACT_VERSIONS) {
      expect(findContractVersionOfTexts(v.artifact, v.disputedArtifact)).toBe(v);
    }
    expect(findContractVersionOfTexts("{}", "{}")).toBeNull();
  });
});
