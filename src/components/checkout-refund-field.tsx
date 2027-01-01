"use client";

import { ChevronDown } from "lucide-react";
import { match } from "ts-pattern";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
} from "@tkstudio/design-system";
import type { RefundField } from "@/hooks/refund-destination";
import { LIGHTNING_ENABLED } from "@/lib/lightning/config";

/** "Send refunds to my wallet", under the Pay button: optional and folded, unless it was filled in before. */
export function CheckoutRefundField({ field }: { field: RefundField }) {
  const { text, setText, state } = field;
  return (
    <Collapsible defaultOpen={text !== ""}>
      <CollapsibleTrigger className="group flex w-full items-center justify-center gap-1.5 text-sm text-muted-foreground">
        Send refunds to my wallet (optional)
        <ChevronDown className="size-4 transition-transform group-aria-expanded:rotate-180 motion-reduce:transition-none" />
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-3">
        <Field invalid={state.kind === "invalid"}>
          <FieldLabel>Refund address</FieldLabel>
          <Input
            placeholder={LIGHTNING_ENABLED ? "tark1… or name@domain" : "tark1…"}
            value={text}
            onChange={(e) => setText(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            mono
            className="text-xs"
          />
          {state.kind === "invalid" && <FieldError>{state.message}</FieldError>}
          <FieldDescription aria-live="polite">
            {match(state)
              .with({ kind: "looking" }, () => "Checking this address…")
              .with({ kind: "lightning" }, () => (
                <>
                  This address cannot receive refunds by itself. We&apos;ll fill it in here if you
                  get a refund: you&apos;ll need this receipt to send it.
                </>
              ))
              .with({ kind: "arkade" }, ({ address, from }) => (
                <>
                  {from && (
                    <>
                      {from} receives refunds at{" "}
                      <span className="font-mono text-xs break-all">{address}</span>.{" "}
                    </>
                  )}
                  Refunds go straight to this wallet. Check it: it cannot be changed after you press
                  Pay. The merchant and Antigone Pay can see this address.
                </>
              ))
              .otherwise(
                () =>
                  "Use an address of your own wallet, not of an exchange. Without one, you collect refunds with your receipt."
              )}
          </FieldDescription>
        </Field>
      </CollapsibleContent>
    </Collapsible>
  );
}
