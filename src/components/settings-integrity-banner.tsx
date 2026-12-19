import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@tkstudio/design-system";
import { ChevronDown, LockKeyhole, ShieldAlert, TriangleAlert } from "lucide-react";

import type { SignedPrefill } from "@/lib/merchant/settings";

type Props<T extends Record<string, string | number | null>> = {
  view: SignedPrefill<T> | null;
  /** Field labels for the "what the server claims" list. */
  labels: Record<keyof T, string>;
  /** The way out of a mismatch (saving the signed values again); omit when there is none. */
  action?: { label: string; onClick: () => void; loading?: boolean };
};

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The technical reason, folded away until someone asks for it. */
function Details({ children }: { children: React.ReactNode }) {
  return (
    <Collapsible className="mt-2">
      <CollapsibleTrigger asChild>
        <Button variant="link" action="muted" size="sm" className="-ml-3 h-auto">
          Details
          <ChevronDown />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-2 flex flex-col gap-2 text-xs">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Silent while everything is verified. When the stored values cannot be shown as verified (no key
 * unlocked in this browser, a session for another identity, or values that do not match what the
 * merchant signed: exactly what a compromised server or database would try) it shows one plain
 * headline, the way out when there is one, and the technical reason collapsed. Renders nothing for
 * `none` / `ok`.
 */
export function SettingsIntegrityBanner<T extends Record<string, string | number | null>>({
  view,
  labels,
  action,
}: Props<T>) {
  if (!view || view.status === "none" || view.status === "ok") return null;

  if (view.status === "locked") {
    return (
      <Alert action="warning" icon={<LockKeyhole />}>
        <AlertTitle>Your key is locked</AlertTitle>
        <AlertDescription>Unlock it to see and change these details.</AlertDescription>
      </Alert>
    );
  }

  if (view.status === "identity-mismatch") {
    return (
      <Alert action="negative" icon={<TriangleAlert />}>
        <AlertTitle>This browser is signed in to another account</AlertTitle>
        <AlertDescription>
          Sign out and sign in again with your own account to change these details.
          <Details>
            <p>{view.reason}</p>
          </Details>
        </AlertDescription>
      </Alert>
    );
  }

  const actionButton = action && (
    <Button
      size="sm"
      variant="outline"
      action="warning"
      className="mt-3"
      loading={action.loading}
      onClick={action.onClick}
    >
      {action.label}
    </Button>
  );

  if (view.status === "mismatch") {
    return (
      <Alert action="warning" icon={<TriangleAlert />}>
        <AlertTitle>These details were changed outside your account</AlertTitle>
        <AlertDescription>
          The form shows what you last saved. Save it again to confirm.
          {actionButton}
          <Details>
            <p>{view.reason}</p>
          </Details>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <Alert action="negative" icon={<ShieldAlert />}>
      <AlertTitle>We couldn&apos;t confirm these details are yours</AlertTitle>
      <AlertDescription>
        Enter them again below and save to confirm.
        <Details>
          <p>{view.reason}</p>
          <div className="flex flex-col gap-1.5 rounded-md bg-muted p-3">
            <p className="font-sans-medium text-foreground">What the server claims (untrusted)</p>
            <dl className="flex flex-col gap-1 font-mono break-all text-foreground">
              {(Object.keys(labels) as (keyof T)[]).map((key) => (
                <div key={String(key)}>
                  <dt className="inline text-muted-foreground">{capitalize(labels[key])}: </dt>
                  <dd className="inline">{view.claimed[key] ?? "none"}</dd>
                </div>
              ))}
            </dl>
          </div>
        </Details>
      </AlertDescription>
    </Alert>
  );
}
