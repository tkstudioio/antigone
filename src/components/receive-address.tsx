"use client";

import { useState } from "react";
import { Plus, Share2 } from "lucide-react";
import {
  Button,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Muted,
  Typography,
} from "@tkstudio/design-system";

import { CopyButton } from "@/components/common/copy-button";
import { ReceiveQr } from "@/components/receive-qr";
import { ReceiveWaiting } from "@/components/receive-waiting";
import { formatPrice } from "@/lib/utils";
import { shortenAddress } from "@/lib/wallet/activity";
import { receiveValue, type ReceiveMode } from "@/lib/wallet/receive-uri";

/**
 * The address side of the Deposit dialog: the QR, the same text to copy or share, and an amount only
 * for who wants one (the plain address is what other wallets and exchanges accept).
 */
export function ReceiveAddress({
  mode,
  addresses,
  amount,
  onAmount,
}: {
  mode: ReceiveMode;
  addresses: { offchainAddress: string; boardingAddress: string };
  amount: string;
  onAmount: (value: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const typed = amount ? Number(amount) : undefined;
  const sats = typed !== undefined && Number.isSafeInteger(typed) && typed > 0 ? typed : undefined;
  const invalid = typed !== undefined && sats === undefined;
  const value = receiveValue(mode, addresses, sats);
  const what = mode === "any" || sats ? "payment request" : "address";
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col items-center gap-3">
        {sats && (
          <Typography variant="figure" className="text-3xl">
            {formatPrice(sats)}
          </Typography>
        )}
        <ReceiveQr value={value} title="QR code to deposit Bitcoin" />
        <Muted className="font-mono text-xs" title={value}>
          {shortenAddress(value, 18, 10)}
        </Muted>
        <div className="flex flex-wrap justify-center gap-2">
          <CopyButton
            showLabel
            value={value}
            label={`Copy ${what}`}
            className="border border-border"
          />
          {canShare && (
            <Button
              size="sm"
              variant="outline"
              action="muted"
              onClick={() => void navigator.share({ text: value }).catch(() => {})}
            >
              <Share2 />
              Share
            </Button>
          )}
        </div>
      </div>

      {asking ? (
        <Field invalid={invalid}>
          <FieldLabel>Amount</FieldLabel>
          <InputGroup>
            <InputGroupInput
              type="number"
              inputMode="numeric"
              autoFocus
              min={1}
              placeholder="0"
              value={amount}
              onChange={(e) => onAmount(e.target.value)}
              className="tabular-nums"
            />
            <InputGroupAddon>sats</InputGroupAddon>
            <InputGroupAddon>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                action="muted"
                onClick={() => {
                  onAmount("");
                  setAsking(false);
                }}
              >
                Remove
              </Button>
            </InputGroupAddon>
          </InputGroup>
          {invalid ? (
            <FieldError>Enter a whole number of sats.</FieldError>
          ) : (
            <FieldDescription>The code fills it in for whoever scans it.</FieldDescription>
          )}
        </Field>
      ) : (
        <Button
          variant="link"
          action="muted"
          size="sm"
          className="self-center"
          onClick={() => setAsking(true)}
        >
          <Plus />
          Set an amount
        </Button>
      )}

      <ReceiveWaiting>You can close this window: the deposit arrives anyway.</ReceiveWaiting>
    </div>
  );
}
