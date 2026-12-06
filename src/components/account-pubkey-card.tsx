"use client";

import { toast } from "react-toastify";
import { CopyIcon } from "lucide-react";

import { Card, CardContent } from "@/components/ui/card";
import { Identicon } from "@/components/identicon";
import { InputGroup, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { useMerchantKey } from "@/hooks/accounts";
import useProfileStore from "@/stores/profile";

/**
 * Shows the public key of the key held in THIS browser (derived from the private key, not the
 * pubkey the server reports) with a copy action. Nothing while the key is locked.
 */
export function AccountPubkeyCard() {
  const key = useMerchantKey();
  const username = useProfileStore((s) => s.account?.username);

  if (!key) return null;
  const { pubkey } = key;

  async function copyPubkey() {
    try {
      await navigator.clipboard.writeText(pubkey);
      toast.success("Public key copied");
    } catch {
      toast.error("Failed to copy the public key");
    }
  }

  return (
    <Card className="py-0">
      <CardContent className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:p-6">
        <div className="flex min-w-0 flex-1 items-center gap-4">
          <Identicon value={pubkey} size={48} />
          <div className="min-w-0 space-y-0.5">
            <p className="truncate text-base font-semibold">{username}</p>
            <p className="text-sm text-muted-foreground">
              Your public key: the only thing the server knows about you.
            </p>
          </div>
        </div>
        <InputGroup className="sm:max-w-xs">
          <InputGroupInput
            readOnly
            value={pubkey}
            aria-label="Your public key"
            className="font-mono text-xs"
          />
          <InputGroupButton onClick={copyPubkey} aria-label="Copy public key">
            <CopyIcon />
          </InputGroupButton>
        </InputGroup>
      </CardContent>
    </Card>
  );
}
