"use client";

import { Card } from "@tkstudio/design-system";
import { KeyRound } from "lucide-react";

import { Identicon } from "@/components/identicon";
import { CopyButton } from "@/components/common/copy-button";
import { useMerchantKey } from "@/hooks/accounts";

/**
 * One compact row with the public key of the key held in THIS browser (derived from the private
 * key, not the pubkey the server reports) and a copy action. Nothing while the key is locked.
 */
export function AccountPubkeyCard() {
  const key = useMerchantKey();

  if (!key) return null;
  const { pubkey } = key;

  return (
    <Card size="sm" className="py-3">
      <div className="flex items-center gap-3 px-4">
        <Identicon value={pubkey} size={32} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-1.5 text-sm font-sans-medium text-foreground">
            <KeyRound className="size-3.5 text-positive-text" aria-hidden />
            Key unlocked in this browser
          </span>
          <span
            className="truncate font-mono text-xs text-muted-foreground"
            title={pubkey}
            aria-label="Your public key"
          >
            {pubkey}
          </span>
        </div>
        <CopyButton value={pubkey} label="Copy public key" successText="Public key copied" />
      </div>
    </Card>
  );
}
