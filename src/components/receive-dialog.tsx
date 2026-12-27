"use client";

import { useState } from "react";
import { ArrowDownLeft, Bitcoin, CloudOff, Zap } from "lucide-react";
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Muted,
} from "@tkstudio/design-system";

import { SHEET_DIALOG } from "@/components/common/ticket";
import { ReceiveAddress } from "@/components/receive-address";
import { ReceiveLightning } from "@/components/receive-lightning";
import { ChoiceList, type Choice } from "@/components/common/choice-list";
import { WalletSuccess } from "@/components/wallet-success";
import { useWalletTransactions } from "@/hooks/wallet";
import { useCreateLightningInvoice } from "@/hooks/wallet-lightning";
import { LIGHTNING_ENABLED } from "@/lib/lightning/config";
import { activityTxid } from "@/lib/wallet/activity";
import type { ReceiveMode } from "@/lib/wallet/receive-uri";
import { useWalletStore } from "@/stores/wallet";

/** Lightning needs an invoice for an amount, so it is not one of the address modes. */
type Method = ReceiveMode | "lightning";

const OPTIONS: Choice<Method>[] = [
  {
    value: "instant",
    label: "Arkade",
    hint: "From an Arkade wallet. Arrives in seconds.",
    icon: <ArrowDownLeft />,
  },
  ...(LIGHTNING_ENABLED
    ? [
        {
          value: "lightning" as const,
          label: "Lightning",
          hint: "From any Lightning wallet. Arrives in seconds.",
          icon: <Zap />,
        },
      ]
    : []),
  {
    value: "bitcoin",
    label: "Bitcoin network",
    hint: "From any Bitcoin wallet or exchange. Arrives after the network confirms it.",
    icon: <Bitcoin />,
  },
];

const TITLES: Record<Method, { title: string; description: string }> = {
  any: {
    title: "Deposit from any wallet",
    description: "One code for Arkade and Bitcoin wallets: the wallet that scans it picks the way.",
  },
  instant: {
    title: "Deposit with Arkade",
    description: "Scan the code with the wallet you deposit from, or copy the address.",
  },
  bitcoin: {
    title: "Deposit on the Bitcoin network",
    description: "Scan the code with the wallet you deposit from, or copy the address.",
  },
  lightning: {
    title: "Deposit with Lightning",
    description: "An invoice asks for an exact amount and is paid once.",
  },
};

/**
 * Deposit, in the same steps as Withdraw: where the money comes from, then what to show the payer (an
 * address with an optional amount, or a Lightning invoice for an exact one). While open it watches
 * the history and turns into "Deposit received" the moment funds arrive.
 */
export function ReceiveDialog({
  children,
  onViewTransaction,
}: {
  /** Custom trigger (rendered as the dialog trigger); defaults to the Deposit button. */
  children?: React.ReactNode;
  /** Opens the received transaction in the activity list. */
  onViewTransaction?: (txid: string) => void;
}) {
  const addresses = useWalletStore((s) => s.addresses);
  const txs = useWalletTransactions();
  const [open, setOpen] = useState(false);
  const [method, setMethod] = useState<Method | null>(null);
  const [amount, setAmount] = useState("");
  const invoice = useCreateLightningInvoice();
  // The transactions already in the history when the dialog opened: anything new and received is
  // the payment being waited for. Null until the history has loaded.
  const [baseline, setBaseline] = useState<ReadonlySet<string> | null>(null);
  if (open && !baseline && txs.data) {
    setBaseline(new Set(txs.data.map((tx) => activityTxid(tx) ?? "")));
  }

  function onOpenChange(next: boolean) {
    setOpen(next);
    setBaseline(null);
    if (!next) {
      setMethod(null);
      setAmount("");
      // The invoice stays payable: the wallet page lists it while it is open.
      invoice.reset();
    }
  }

  function back() {
    // From an invoice back to its amount, from there to the choice.
    if (method === "lightning" && invoice.data) return invoice.reset();
    invoice.reset();
    setAmount("");
    setMethod(null);
  }

  const arrived =
    open && baseline
      ? txs.data?.find(
          (tx) => (tx.type as string) === "RECEIVED" && !baseline.has(activityTxid(tx) ?? "")
        )
      : undefined;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        {children ?? (
          <Button size="lg">
            <ArrowDownLeft />
            Deposit
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className={SHEET_DIALOG}>
        {arrived ? (
          <>
            <WalletSuccess title="Deposit received" amount={Math.abs(arrived.amount)}>
              {!arrived.settled && (
                <Muted>Incoming · confirming. It is yours; it just needs a confirmation.</Muted>
              )}
            </WalletSuccess>
            <DialogFooter className="sm:flex-col">
              {onViewTransaction && (
                <Button
                  variant="outline"
                  action="muted"
                  className="w-full"
                  onClick={() => {
                    const id = activityTxid(arrived);
                    onOpenChange(false);
                    if (id) onViewTransaction(id);
                  }}
                >
                  View transaction
                </Button>
              )}
              <Button className="w-full" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </DialogFooter>
          </>
        ) : !method ? (
          <>
            <DialogHeader>
              <DialogTitle>Deposit Bitcoin</DialogTitle>
              <DialogDescription>How do you want to deposit?</DialogDescription>
            </DialogHeader>
            <ChoiceList options={OPTIONS} onChoose={setMethod} />
            <Button
              variant="link"
              action="muted"
              size="sm"
              className="self-center"
              onClick={() => setMethod("any")}
            >
              Not sure? Use one code for Arkade and Bitcoin
            </Button>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{TITLES[method].title}</DialogTitle>
              <DialogDescription>{TITLES[method].description}</DialogDescription>
            </DialogHeader>
            {method === "lightning" ? (
              <ReceiveLightning amount={amount} onAmount={setAmount} invoice={invoice} />
            ) : addresses ? (
              <ReceiveAddress
                mode={method}
                addresses={addresses}
                amount={amount}
                onAmount={setAmount}
              />
            ) : (
              <Alert action="negative" icon={<CloudOff />}>
                <AlertDescription>
                  Your addresses are not ready: the Arkade operator is unreachable. Try again in a
                  moment.
                </AlertDescription>
              </Alert>
            )}
            <Button variant="ghost" action="muted" disabled={invoice.isPending} onClick={back}>
              Back
            </Button>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
