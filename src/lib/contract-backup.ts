import { networks } from "@arkade-os/sdk";
import { base64urlnopad } from "@scure/base";
import { z } from "zod";
import type { NetworkName, OperatorInfo } from "@/lib/ark/operator";
import { deriveContract, type DerivedContract } from "@/lib/contract/derive";
import type { PaymentParams } from "@/lib/contract/params";
import { paymentParamsSchema, type VerifiedPayment } from "@/lib/contract/verify";
import { findContractVersion, type ContractVersion } from "@/lib/contract/versions";

// What a buyer needs, besides the receipt code, to act on the payment when the gateway is gone: the
// receipt code gives the key, this gives the contract. Holds no secret. Written only from a VERIFIED
// contract (docs/checkout.md, "Without the gateway").

const hexText = (chars: number) => z.string().regex(new RegExp(`^[0-9a-f]{${chars}}$`));

export const contractBackupSchema = z.object({
  v: z.literal(1),
  paymentId: z.string().max(64),
  reference: z.string().max(128).nullable(),
  nonce: hexText(64),
  /** `contractVersionOf`: which bundled (or archived) artifacts the contract is built with. */
  contractVersion: hexText(64),
  address: z.string().max(200),
  params: paymentParamsSchema,
  /** The operator's numbers the address was derived with: they may change later. */
  operator: z.object({
    signerPubkey: hexText(66),
    emulatorPubkey: hexText(66),
    exitDelay: z.number().int().positive(),
    network: z.custom<NetworkName>((v) => typeof v === "string" && v in networks),
  }),
});

export type ContractBackup = z.infer<typeof contractBackupSchema>;

/** The backup of a contract this browser verified. */
export function contractBackup(
  view: { id: string; reference: string | null; nonce: string },
  verified: VerifiedPayment,
  operator: OperatorInfo
): ContractBackup {
  return {
    v: 1,
    paymentId: view.id,
    reference: view.reference,
    nonce: view.nonce,
    contractVersion: verified.version.id,
    address: verified.address,
    params: verified.params,
    operator: {
      signerPubkey: operator.signerPubkey,
      emulatorPubkey: operator.emulatorPubkey,
      exitDelay: operator.exitDelay,
      network: operator.network,
    },
  };
}

const PREFIX = "agpay1.";

/** One line without spaces, so it survives a PDF's line wrapping and copy-paste. */
export function encodeContractBackup(backup: ContractBackup): string {
  return PREFIX + base64urlnopad.encode(new TextEncoder().encode(JSON.stringify(backup)));
}

/** The backup in `text` (white space ignored), or null when it is not one. */
export function decodeContractBackup(text: string): ContractBackup | null {
  const compact = text.replace(/\s+/g, "");
  if (!compact.startsWith(PREFIX)) return null;
  try {
    const json = new TextDecoder().decode(base64urlnopad.decode(compact.slice(PREFIX.length)));
    return contractBackupSchema.parse(JSON.parse(json));
  } catch {
    return null;
  }
}

/**
 * The contract of a backup, re-derived with no gateway: the parameters, scripts and artifacts every
 * spend builder takes. Throws when the contract version is unknown or the derived address is not
 * the saved one (a damaged backup).
 */
export async function restoreContract(
  backup: ContractBackup
): Promise<{ params: PaymentParams; derived: DerivedContract; version: ContractVersion }> {
  const version = findContractVersion(backup.contractVersion);
  if (!version) throw new Error("This app does not know the backup's contract version");
  const derived = await deriveContract(backup.params, backup.operator, version);
  if (derived.address !== backup.address) {
    throw new Error("The backup is damaged: it does not give its own contract address");
  }
  return { params: backup.params, derived, version };
}
