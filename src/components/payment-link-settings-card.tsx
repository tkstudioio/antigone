"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useMerchantSettings, useSaveCheckoutSettings } from "@/hooks/merchant";
import { LINK_TTL_PRESETS, linkTtlLabel } from "@/lib/payment-link";

const GATEWAY_DEFAULT = "default";

/** The default lifetime of new payment links: a preset, or the gateway's default. Signed. */
export function PaymentLinkSettingsCard() {
  const { query, merchant, settings: view } = useMerchantSettings();
  const save = useSaveCheckoutSettings();
  const stored = merchant?.defaultLinkTtlMinutes ?? null;
  // ponytail: one select, plain state instead of a react-hook-form form.
  const [choice, setChoice] = useState<string | null>(null);
  const value = choice ?? (stored === null ? GATEWAY_DEFAULT : String(stored));

  if (!query.data) return null;
  const gatewayDefault = query.data.gatewayDefaultLinkTtlMinutes;
  // Like the business settings: nothing to sign without a row, an unlocked key or the right one.
  const blocked = !merchant || view?.status === "locked" || view?.status === "identity-mismatch";
  // A stored value that is not a preset still shows (set through an older client or the API).
  const options =
    LINK_TTL_PRESETS.some((p) => p.minutes === stored) || stored === null
      ? LINK_TTL_PRESETS
      : [...LINK_TTL_PRESETS, { minutes: stored, label: linkTtlLabel(stored) }];

  const onSave = () =>
    save.mutate(
      { defaultLinkTtlMinutes: value === GATEWAY_DEFAULT ? null : Number(value) },
      { onSuccess: () => setChoice(null) }
    );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Payment links</CardTitle>
        <CardDescription>
          How long a new payment link can be opened. Once the customer starts paying they have a few
          minutes to pay, whatever the link&apos;s lifetime.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Field>
          <FieldLabel htmlFor="default-link-ttl">Default link lifetime</FieldLabel>
          <Select value={value} onValueChange={setChoice} disabled={blocked}>
            <SelectTrigger id="default-link-ttl" className="w-full sm:w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={GATEWAY_DEFAULT}>
                Gateway default ({linkTtlLabel(gatewayDefault)})
              </SelectItem>
              {options.map((p) => (
                <SelectItem key={p.minutes} value={String(p.minutes)}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldDescription>
            {merchant
              ? "Each new payment can still choose its own lifetime."
              : "Save your business settings first."}
          </FieldDescription>
        </Field>
      </CardContent>
      <CardFooter>
        <Button
          type="button"
          onClick={onSave}
          disabled={blocked || save.isPending || choice === null}
        >
          {save.isPending ? "Signing…" : "Sign and save"}
        </Button>
      </CardFooter>
    </Card>
  );
}
