"use client";

import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { ChevronDown, Wallet } from "lucide-react";

import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@tkstudio/design-system";
import { CopyButton } from "@/components/common/copy-button";
import { DetailList, DetailRow } from "@/components/common/detail-row";
import { formatWhen } from "@/components/receipt-presentation";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { formatPrice, satsToBtc } from "@/lib/utils";

type Props = {
  /** The VERIFIED contract: every value shown here was checked in this browser. */
  verified: VerifiedPayment;
  refundAddress: string;
  /** The buyer entered `refundAddress`: it is said openly, as the last chance to spot a mistake. */
  ownAddress?: boolean;
  /** Priced in a currency: the total above leads with it, so the sats to type are said again. */
  priced?: boolean;
};

/** One labelled value with its copy button (the common icon button, which toasts "Copied"). */
export function CopyRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center gap-2 rounded-md bg-muted px-3 py-1.5">
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="truncate font-mono text-xs text-foreground" title={value}>
          {value}
        </p>
      </div>
      <CopyButton value={value} label={`Copy ${label.toLowerCase()}`} />
    </div>
  );
}

/** QR codes need dark-on-light with a quiet zone to scan reliably, in both themes. */
export function QrBox({ value, title }: { value: string; title: string }) {
  return (
    <div className="mx-auto w-full max-w-56 rounded-lg bg-white p-3 shadow-sm ring-1 ring-border">
      <QRCodeSVG
        value={value}
        size={256}
        level="M"
        marginSize={0}
        bgColor="#ffffff"
        fgColor="#000000"
        title={title}
        className="block h-auto w-full"
      />
    </div>
  );
}

/**
 * The payment request, built ONLY from the verified result (address re-derived in this browser,
 * amount from the verified parameters). Never rendered from the server's raw values. The QR and
 * the "Open in wallet" button carry the same request, amount included; "address only" is a small
 * secondary choice.
 */
export function CheckoutPayStep({
  verified,
  refundAddress,
  ownAddress = false,
  priced = false,
}: Props) {
  const [addressOnly, setAddressOnly] = useState(false);
  const { params, address } = verified;
  const request = `bitcoin:?ark=${address}&amount=${satsToBtc(params.amount)}`;
  const qrValue = addressOnly ? address : request;

  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <QrBox
          value={qrValue}
          title={addressOnly ? "QR code of the payment address" : "QR code of the payment request"}
        />
        <p className="text-center text-sm text-muted-foreground" aria-live="polite">
          {addressOnly
            ? `Address only: enter ${priced ? formatPrice(params.amount) : "the amount"} in your wallet`
            : "Scan with an Arkade wallet"}
        </p>
      </div>

      <Button size="lg" className="w-full" asChild>
        <a href={request}>
          <Wallet />
          Open in wallet
        </a>
      </Button>

      <div className="space-y-2">
        <CopyRow label="Payment request" value={request} />
        <CopyRow label="Address" value={address} />
        <div className="flex justify-center">
          <Button
            type="button"
            variant="link"
            action="muted"
            size="sm"
            onClick={() => setAddressOnly((value) => !value)}
          >
            {addressOnly ? "Show the request with the amount" : "Show the address only"}
          </Button>
        </div>
      </div>

      {ownAddress && (
        <p className="text-center text-xs text-muted-foreground">
          Refunds go to your wallet: <span className="font-mono break-all">{refundAddress}</span>
        </p>
      )}

      <Collapsible className="border-t border-dashed border-input pt-4">
        <CollapsibleTrigger className="group flex w-full items-center justify-between gap-2 text-left text-sm">
          <span className="font-medium">
            Protected until {formatWhen(params.claimAt * 1000)} · service fee included
          </span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-aria-expanded:rotate-180 motion-reduce:transition-none" />
        </CollapsibleTrigger>
        <CollapsibleContent className="pt-3">
          <DetailList>
            <DetailRow label="The merchant receives">
              {formatPrice(params.amount - params.fee)}
            </DetailRow>
            <DetailRow label="Service fee">{formatPrice(params.fee)}</DetailRow>
            <DetailRow label="Report a problem until">
              {formatWhen(params.claimAt * 1000)}
            </DetailRow>
            <DetailRow label="A refund can only go to" mono>
              {refundAddress}
            </DetailRow>
          </DetailList>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
