import { TriangleAlert } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/**
 * Shown when the settings the server returned do not match what the merchant signed: a changed
 * payout address or webhook URL is exactly what a compromised server or database would try.
 */
export function SettingsIntegrityBanner({ reason }: { reason: string }) {
  return (
    <Alert action="negative">
      <TriangleAlert />
      <AlertTitle>Settings do not match what you signed</AlertTitle>
      <AlertDescription>
        <p>{reason}</p>
        <p>
          Do not trust the values stored on the server. Saving the form again signs the settings
          shown here and replaces the stored ones.
        </p>
      </AlertDescription>
    </Alert>
  );
}
