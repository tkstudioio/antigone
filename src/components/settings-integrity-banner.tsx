import { TriangleAlert } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { SettingsFormPrefill } from "@/lib/merchant/settings";

type Props = { view: Exclude<SettingsFormPrefill, { status: "none" | "ok" }> };

/**
 * Shown when the settings the server returned do not match what the merchant signed: a changed
 * payout address or webhook URL is exactly what a compromised server or database would try.
 */
export function SettingsIntegrityBanner({ view }: Props) {
  if (view.status === "mismatch") {
    return (
      <Alert action="negative">
        <TriangleAlert />
        <AlertTitle>Settings do not match what you signed</AlertTitle>
        <AlertDescription>
          <p>{view.reason}</p>
          <p>
            The values in the form below are the ones you signed. Saving signs them again and
            replaces the stored ones.
          </p>
        </AlertDescription>
      </Alert>
    );
  }

  const { claimed } = view;
  return (
    <Alert action="negative">
      <TriangleAlert />
      <AlertTitle>Signature invalid: re-enter your settings</AlertTitle>
      <AlertDescription>
        <p>{view.reason}</p>
        <p>
          The server cannot prove these settings were signed by you, so the form is left empty.
          Enter your settings again to sign them.
        </p>
        <dl className="mt-2 space-y-1 font-mono text-xs break-all">
          <dt className="font-sans font-medium">What the server claims (untrusted)</dt>
          <dd>Name: {claimed.displayName}</dd>
          <dd>Payout address: {claimed.payoutAddress}</dd>
          <dd>Webhook URL: {claimed.webhookUrl ?? "none"}</dd>
        </dl>
      </AlertDescription>
    </Alert>
  );
}
