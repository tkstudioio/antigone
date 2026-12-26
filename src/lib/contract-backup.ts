import { networks } from "@arkade-os/sdk";
import { sha256 } from "@noble/hashes/sha2.js";
import { createBase58check } from "@scure/base";
import { z } from "zod";
import type { NetworkName, OperatorInfo } from "@/lib/ark/operator";
import { samePubkey } from "@/lib/auth/verify-signed-action";
import { deriveContract } from "@/lib/contract/derive";
import { paymentParamsSchema, type VerifiedPayment } from "@/lib/contract/verify";
import { findContractVersion } from "@/lib/contract/versions";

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
  /** The merchant's signed name and the arbiter-signed fee rate, for display. */
  displayName: z.string().max(200),
  feeBps: z.number().int().nonnegative(),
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
    displayName: verified.displayName,
    feeBps: verified.feeBps,
    operator: {
      signerPubkey: operator.signerPubkey,
      emulatorPubkey: operator.emulatorPubkey,
      exitDelay: operator.exitDelay,
      network: operator.network,
    },
  };
}

const PREFIX = "agpay1";
const base58check = createBase58check(sha256);

/**
 * One word of letters and digits (base58 with a 4-byte checksum): a PDF viewer may break the line
 * anywhere, drop or add a hyphen there, and it still reads back.
 */
export function encodeContractBackup(backup: ContractBackup): string {
  return PREFIX + base58check.encode(new TextEncoder().encode(JSON.stringify(backup)));
}

/** The backup in `text` (anything but letters and digits is ignored), or null: a typo is caught. */
export function decodeContractBackup(text: string): ContractBackup | null {
  const compact = text.replace(/[^0-9A-Za-z]/g, "");
  if (!compact.startsWith(PREFIX)) return null;
  try {
    const json = new TextDecoder().decode(base58check.decode(compact.slice(PREFIX.length)));
    return contractBackupSchema.parse(JSON.parse(json));
  } catch {
    return null;
  }
}

/**
 * The contract of a backup, re-derived with no gateway, as the spend builders take it. `buyerPubkey`
 * is the key the buyer holds (the attempt's, or the one the receipt code derives): a backup of a
 * contract for another key is someone else's, whatever it says. Throws on that, on an unknown
 * contract version, and when the derived address is not the saved one (a damaged backup).
 */
export async function restoreContract(
  backup: ContractBackup,
  buyerPubkey: string
): Promise<VerifiedPayment> {
  if (!samePubkey(backup.params.buyerPk, buyerPubkey)) {
    throw new Error("The recovery data is not for this receipt code");
  }
  const version = findContractVersion(backup.contractVersion);
  if (!version) throw new Error("This app does not know the backup's contract version");
  const derived = await deriveContract(backup.params, backup.operator, version);
  if (derived.address !== backup.address) {
    throw new Error("The backup is damaged: it does not give its own contract address");
  }
  return {
    ok: true,
    params: backup.params,
    address: derived.address,
    derived,
    version,
    displayName: backup.displayName,
    feeBps: backup.feeBps,
  };
}
