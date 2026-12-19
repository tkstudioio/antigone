import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@tkstudio/design-system";
import { ChevronDown, LockKeyhole, ShieldAlert, ShieldCheck, TriangleAlert } from "lucide-react";
import { match } from "ts-pattern";

import type { MerchantVerification } from "@/hooks/payments";
import { MISMATCH_LABELS } from "@/lib/contract/verify";

/** The customer-worded labels, reworded where the merchant's check means something else. */
const MERCHANT_LABELS: Record<string, string> = {
  ...MISMATCH_LABELS,
  merchantPk: "The payment is not set up for the account unlocked in this browser",
  merchantScript: "The payout does not go to a wallet address you saved",
  buyerPk: "The customer key differs from the one shown",
  buyerRefundScript: "The customer's refund address differs from the one shown",
  claimAt: "The review deadline differs from the one shown",
  arbiterPk: "The independent reviewer is not the one this browser trusts",
};

/**
 * Where this browser's check of the payment stands. Quiet by design: nothing while all is well
 * (the header pill says "Verified") or while there is nothing to check yet; a full alert only when
 * the merchant must act or something is wrong. "Verified" only for a contract re-derived here and
 * checked against the merchant key held in this browser; every action that moves funds is
 * disabled otherwise, and the alert says so once.
 */
export function PaymentVerificationBadge({ verification }: { verification: MerchantVerification }) {
  return match(verification)
    .with({ status: "loading" }, { status: "no-contract" }, { status: "verified" }, () => null)
    .with({ status: "locked" }, () => (
      <Alert action="warning" icon={<LockKeyhole />}>
        <AlertTitle>Unlock your account to check this payment</AlertTitle>
        <AlertDescription>
          This browser confirms every payment is safe before you refund it. Until you unlock your
          account, refunds are paused.
        </AlertDescription>
      </Alert>
    ))
    .with({ status: "identity-mismatch" }, () => (
      <Alert action="negative" icon={<TriangleAlert />}>
        <AlertTitle>You are signed in with a different account</AlertTitle>
        <AlertDescription>
          The account on the server is not the one unlocked in this browser. Sign out and sign in
          again with the account you use. Refunds are paused.
        </AlertDescription>
      </Alert>
    ))
    .with({ status: "error" }, ({ detail }) => (
      <Alert action="warning" icon={<ShieldAlert />}>
        <AlertTitle>We could not confirm this payment is safe yet</AlertTitle>
        <AlertDescription>
          {detail} Reload the page to try again. Refunds are paused until it is confirmed.
        </AlertDescription>
      </Alert>
    ))
    .with({ status: "blocked" }, ({ mismatches }) => (
      <Alert action="negative" icon={<ShieldAlert />}>
        <AlertTitle>This payment did not pass the safety check</AlertTitle>
        <AlertDescription>
          <p>
            Do not hand over goods against it. Refunds are paused. If it does not clear up, contact
            support.
          </p>
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button type="button" variant="link" action="muted" size="sm" className="-ml-3">
                What did not match <ChevronDown />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul className="flex list-disc flex-col gap-1 pl-5">
                {mismatches.map((name) => (
                  <li key={name}>{MERCHANT_LABELS[name] ?? name}</li>
                ))}
              </ul>
            </CollapsibleContent>
          </Collapsible>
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
    .with({ status: "no-contract" }, () => null)
    .with({ status: "locked" }, () => (
      <Badge variant="soft" action="warning">
        <LockKeyhole className="size-3" aria-hidden />
        Account locked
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

/** Why refunds are paused, in one sentence; null once verified. */
export function verificationBlockReason(verification: MerchantVerification): string | null {
  return match(verification)
    .with({ status: "verified" }, () => null)
    .with({ status: "loading" }, () => "this payment is still being checked")
    .with({ status: "no-contract" }, () => "the customer has not started paying yet")
    .with({ status: "locked" }, () => "unlock your account so this browser can check it")
    .with({ status: "identity-mismatch" }, () => "you are signed in with a different account")
    .with({ status: "blocked" }, () => "it did not pass the safety check")
    .with({ status: "error" }, () => "it could not be checked yet")
    .exhaustive();
}
