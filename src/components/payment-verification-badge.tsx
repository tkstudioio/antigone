import { Loader2, LockKeyhole, ShieldAlert, ShieldCheck, TriangleAlert } from "lucide-react";
import { match } from "ts-pattern";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
      <Alert action="muted">
        <Loader2 className="animate-spin" />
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
      <Alert action="muted">
        <LockKeyhole />
        <AlertTitle>Unlock your key to verify</AlertTitle>
        <AlertDescription>
          The contract is checked against the key held in this browser. Until then nothing is
          verified and refunds, releases and renewals are disabled.
        </AlertDescription>
      </Alert>
    ))
    .with({ status: "identity-mismatch" }, () => (
      <Alert action="negative">
        <TriangleAlert />
        <AlertTitle>Identity mismatch</AlertTitle>
        <AlertDescription>
          The server reports a different account than the key unlocked in this browser. Sign out and
          sign in again with the account you control.
        </AlertDescription>
      </Alert>
    ))
    .with({ status: "error" }, ({ detail }) => (
      <Alert action="negative">
        <ShieldAlert />
        <AlertTitle>Not verified: the contract could not be checked</AlertTitle>
        <AlertDescription>{detail} Reload the page to try again.</AlertDescription>
      </Alert>
    ))
    .with({ status: "blocked" }, ({ mismatches }) => (
      <Alert action="negative">
        <ShieldAlert />
        <AlertTitle>Not verified: the contract does not match your evidence</AlertTitle>
        <AlertDescription>
          <ul className="list-disc pl-5">
            {mismatches.map((name) => (
              <li key={name}>{MERCHANT_LABELS[name] ?? name}</li>
            ))}
          </ul>
          <p>Do not ship against this payment. Refunds, releases and renewals are disabled.</p>
        </AlertDescription>
      </Alert>
    ))
    .with({ status: "verified" }, ({ verified }) => (
      <Alert action="positive">
        <ShieldCheck />
        <AlertTitle>Verified</AlertTitle>
        <AlertDescription>
          The contract was re-derived in this browser: it pays your signed payout address and its
          address is <span className="font-mono break-all">{verified.address}</span>.
        </AlertDescription>
      </Alert>
    ))
    .exhaustive();
}
