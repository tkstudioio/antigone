import { Alert, AlertDescription, AlertTitle, Badge, Spinner } from "@tkstudio/design-system";
import { LockKeyhole, ShieldAlert, ShieldCheck, TriangleAlert } from "lucide-react";
import { match } from "ts-pattern";

import type { MerchantVerification } from "@/hooks/payments";
import { MISMATCH_LABELS } from "@/lib/contract/verify";

/** The buyer-worded labels, reworded where the merchant's check means something else. */
const MERCHANT_LABELS: Record<string, string> = {
  ...MISMATCH_LABELS,
  merchantPk: "The contract is not for the key unlocked in this browser",
  merchantScript: "The payout does not go to a payout address you signed",
  buyerPk: "The buyer key differs from the one shown",
  buyerRefundScript: "The buyer's refund address differs from the one shown",
  claimAt: "The dispute deadline differs from the one shown",
  arbiterPk: "The arbiter is not the one this browser trusts",
};

/**
 * Where this browser's check of the payment's contract stands. "Verified" only for a contract
 * re-derived here and checked against the merchant key held in this browser; every action that
 * moves funds is disabled otherwise.
 */
export function PaymentVerificationBadge({ verification }: { verification: MerchantVerification }) {
  return match(verification)
    .with({ status: "loading" }, () => (
      <Alert action="muted" icon={<Spinner size="sm" />}>
        <AlertTitle>Verifying the contract in this browser…</AlertTitle>
      </Alert>
    ))
    .with({ status: "no-contract" }, () => (
      <Alert action="muted">
        <AlertTitle>No contract yet</AlertTitle>
        <AlertDescription>The buyer has not opened the checkout.</AlertDescription>
      </Alert>
    ))
    .with({ status: "locked" }, () => (
      <Alert action="warning" icon={<LockKeyhole />}>
        <AlertTitle>Unlock your key to verify</AlertTitle>
        <AlertDescription>
          The contract is checked against the key held in this browser. Until then nothing is
          verified and refunds, releases and renewals are disabled.
        </AlertDescription>
      </Alert>
    ))
    .with({ status: "identity-mismatch" }, () => (
      <Alert action="negative" icon={<TriangleAlert />}>
        <AlertTitle>Identity mismatch</AlertTitle>
        <AlertDescription>
          The server reports a different account than the key unlocked in this browser. Sign out and
          sign in again with the account you control.
        </AlertDescription>
      </Alert>
    ))
    .with({ status: "error" }, ({ detail }) => (
      <Alert action="negative" icon={<ShieldAlert />}>
        <AlertTitle>Not verified: the contract could not be checked</AlertTitle>
        <AlertDescription>{detail} Reload the page to try again.</AlertDescription>
      </Alert>
    ))
    .with({ status: "blocked" }, ({ mismatches }) => (
      <Alert action="negative" icon={<ShieldAlert />}>
        <AlertTitle>Not verified: the contract does not match your evidence</AlertTitle>
        <AlertDescription>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {mismatches.map((name) => (
              <li key={name}>{MERCHANT_LABELS[name] ?? name}</li>
            ))}
          </ul>
          <p className="mt-2">
            Do not ship against this payment. Refunds, releases and renewals are disabled.
          </p>
        </AlertDescription>
      </Alert>
    ))
    .with({ status: "verified" }, ({ verified }) => (
      <Alert action="positive" icon={<ShieldCheck />}>
        <AlertTitle>Verified</AlertTitle>
        <AlertDescription>
          The contract was re-derived in this browser: it pays your signed payout address and its
          address is <span className="font-mono break-all">{verified.address}</span>.
        </AlertDescription>
      </Alert>
    ))
    .exhaustive();
}

/**
 * The verification state as one short pill, for a page heading; the full explanation is
 * `PaymentVerificationBadge`.
 */
export function PaymentVerificationPill({ verification }: { verification: MerchantVerification }) {
  return match(verification)
    .with({ status: "verified" }, () => (
      <Badge variant="soft" action="positive">
        <ShieldCheck className="size-3" aria-hidden />
        Verified
      </Badge>
    ))
    .with({ status: "loading" }, () => (
      <Badge variant="soft" action="muted">
        Verifying…
      </Badge>
    ))
    .with({ status: "no-contract" }, () => (
      <Badge variant="soft" action="muted">
        No contract yet
      </Badge>
    ))
    .with({ status: "locked" }, () => (
      <Badge variant="soft" action="warning">
        <LockKeyhole className="size-3" aria-hidden />
        Key locked
      </Badge>
    ))
    .with({ status: "identity-mismatch" }, { status: "blocked" }, { status: "error" }, () => (
      <Badge variant="soft" action="negative">
        <ShieldAlert className="size-3" aria-hidden />
        Not verified
      </Badge>
    ))
    .exhaustive();
}

/** Why the actions that move funds are disabled, in one sentence; null once verified. */
export function verificationBlockReason(verification: MerchantVerification): string | null {
  return match(verification)
    .with({ status: "verified" }, () => null)
    .with({ status: "loading" }, () => "the contract is still being verified in this browser")
    .with({ status: "no-contract" }, () => "the buyer has not opened the checkout yet")
    .with({ status: "locked" }, () => "unlock your key so this browser can verify the contract")
    .with({ status: "identity-mismatch" }, () => "the session is for another account than your key")
    .with({ status: "blocked" }, () => "the contract does not match your evidence")
    .with({ status: "error" }, () => "the contract could not be checked")
    .exhaustive();
}
