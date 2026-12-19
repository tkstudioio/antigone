import { Alert, AlertDescription, AlertTitle } from "@tkstudio/design-system";
import { LockKeyhole, ShieldAlert, TriangleAlert } from "lucide-react";

import type { SignedPrefill } from "@/lib/merchant/settings";

type Props<T extends Record<string, string | number | null>> = {
  view: SignedPrefill<T> | null;
  /** Field labels for the "what the server claims" list. */
  labels: Record<keyof T, string>;
};

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Shown whenever the stored values cannot be shown as verified: no key unlocked in this browser,
 * a session for another identity, or values that do not match what the merchant signed (a changed
 * payout address or webhook URL is exactly what a compromised server or database would try).
 * Renders nothing for `none` / `ok`.
 */
export function SettingsIntegrityBanner<T extends Record<string, string | number | null>>({
  view,
  labels,
}: Props<T>) {
  if (!view || view.status === "none" || view.status === "ok") return null;

  if (view.status === "locked") {
    return (
      <Alert action="warning" icon={<LockKeyhole />}>
        <AlertTitle>Unlock your key to verify</AlertTitle>
        <AlertDescription>
          Stored values are checked against the key held in this browser. Unlock it to see and edit
          them; nothing is pre-filled until then.
        </AlertDescription>
      </Alert>
    );
  }

  if (view.status === "identity-mismatch") {
    return (
      <Alert action="negative" icon={<TriangleAlert />}>
        <AlertTitle>Identity mismatch</AlertTitle>
        <AlertDescription>
          <p>{view.reason}</p>
          <p>Nothing is pre-filled. Sign out and sign in again with the account you control.</p>
        </AlertDescription>
      </Alert>
    );
  }

  if (view.status === "mismatch") {
    return (
      <Alert action="warning" icon={<TriangleAlert />}>
        <AlertTitle>Stored values do not match what you signed</AlertTitle>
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

  return (
    <Alert action="negative" icon={<ShieldAlert />}>
      <AlertTitle>Signature invalid: re-enter these values</AlertTitle>
      <AlertDescription>
        <p>{view.reason}</p>
        <p>
          The server cannot prove these values were signed by you, so the form is left empty. Enter
          them again to sign them.
        </p>
        <div className="mt-3 flex flex-col gap-1.5 rounded-md bg-muted p-3">
          <p className="text-xs font-sans-medium text-foreground">
            What the server claims (untrusted)
          </p>
          <dl className="flex flex-col gap-1 font-mono text-xs break-all text-foreground">
            {(Object.keys(labels) as (keyof T)[]).map((key) => (
              <div key={String(key)}>
                <dt className="inline text-muted-foreground">{capitalize(labels[key])}: </dt>
                <dd className="inline">{view.claimed[key] ?? "none"}</dd>
              </div>
            ))}
          </dl>
        </div>
      </AlertDescription>
    </Alert>
  );
}
