"use client";

import { useState } from "react";
import { ArrowUpFromLine, CheckCircle2, ClipboardPaste, Link2, UserRound } from "lucide-react";
import {
  Alert,
  AlertDescription,
  Amount,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Muted,
  toast,
} from "@tkstudio/design-system";

import { DetailList, DetailRow } from "@/components/common/detail-row";
import {
  useDestinationContext,
  useSendPayment,
  useWalletBalance,
  type SendResult,
} from "@/hooks/wallet";
import { normalizeScanned } from "@/lib/ark/payment-uri";
import { formatPrice } from "@/lib/utils";
import { shortenAddress } from "@/lib/wallet/activity";
import { resolveDestination, type ResolvedDestination } from "@/lib/wallet/destination";
import useProfileStore from "@/stores/profile";

type Step = "form" | "review" | "sent";

const CHIP_ACTION = { self: "primary", external: "muted", onchain: "warning" } as const;

/** Where the money goes, in words: an account's name for one of the user's own, else the address. */
function destinationText(d: ResolvedDestination) {
  return d.toAccountName ?? shortenAddress(d.address, 14, 8);
}

function toLabel(d: ResolvedDestination) {
  if (d.toAccountName) return `Your account ${d.toAccountName}`;
  if (d.kind === "self") return "Your own address";
  return d.kind === "onchain" ? "Bitcoin address" : "External wallet";
}

function ArrivalNote({ destination }: { destination: ResolvedDestination }) {
  return destination.route === "onchain"
    ? "Arrives after the network confirms it"
    : "Arrives in seconds";
}

/**
 * Send, in three states in one dialog: the destination and amount together (the app names what the
 * address is as soon as it parses), a review, and a confirmation. A direct transfer involves no
 * smart contract, so the confirmation says there is no receipt.
 */
export function SendDialog({
  children,
  onViewTransaction,
}: {
  /** Custom trigger (rendered as the dialog trigger); defaults to the Send button. */
  children?: React.ReactNode;
  /** Opens the sent transaction in the activity list. */
  onViewTransaction?: (txid: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>("form");
  const [destination, setDestination] = useState("");
  const [amount, setAmount] = useState("");
  const [result, setResult] = useState<SendResult | null>(null);
  const send = useSendPayment();
  const balance = useWalletBalance();
  const context = useDestinationContext();
  const username = useProfileStore((s) => s.account?.username);

  const available = balance.data?.available ?? 0;
  const typed = destination.trim();
  const resolved = typed && context ? resolveDestination(typed, context) : null;
  const unrecognized = !!typed && !resolved;
  const sats = resolved?.uriAmount ?? (amount ? Number(amount) : 0);
  const validSats = Number.isSafeInteger(sats) && sats > 0;
  const tooMuch = validSats && sats > available;
  const canReview = !!resolved && !resolved.pointless && validSats && !tooMuch;

  function reset() {
    setStep("form");
    setDestination("");
    setAmount("");
    setResult(null);
    send.reset();
  }

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) reset();
  }

  async function paste() {
    try {
      setDestination(normalizeScanned(await navigator.clipboard.readText()));
    } catch {
      toast.error("Clipboard access was denied: paste the address into the field instead.");
    }
  }

  async function confirm() {
    if (!resolved || !validSats) return;
    const done = await send.mutateAsync({ destination: resolved, amount: sats });
    setResult(done);
    setStep("sent");
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        {children ?? (
          <Button variant="outline" action="muted">
            <ArrowUpFromLine />
            Send
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-md">
        {step === "form" && (
          <>
            <DialogHeader>
              <DialogTitle>Send Bitcoin</DialogTitle>
              <DialogDescription>To any Arkade or Bitcoin address.</DialogDescription>
            </DialogHeader>
            <form
              className="flex flex-col gap-6"
              onSubmit={(e) => {
                e.preventDefault();
                if (canReview) setStep("review");
              }}
            >
              <FieldGroup>
                <Field invalid={unrecognized}>
                  <FieldLabel>To</FieldLabel>
                  <InputGroup>
                    <InputGroupInput
                      mono
                      autoFocus
                      placeholder="Paste an address"
                      value={destination}
                      onChange={(e) => setDestination(e.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <InputGroupAddon>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        action="muted"
                        onClick={() => void paste()}
                      >
                        <ClipboardPaste />
                        Paste
                      </Button>
                    </InputGroupAddon>
                  </InputGroup>
                  {unrecognized && (
                    <FieldError>
                      That is not an Arkade or Bitcoin address. Check it and try again.
                    </FieldError>
                  )}
                  {resolved && (
                    <div className="flex">
                      <Badge variant="soft" action={CHIP_ACTION[resolved.kind]}>
                        {resolved.kind === "self" ? <UserRound /> : <Link2 />}
                        {resolved.chip}
                      </Badge>
                    </div>
                  )}
                </Field>

                <Field invalid={!!tooMuch}>
                  <FieldLabel>Amount</FieldLabel>
                  <InputGroup>
                    <InputGroupInput
                      type="number"
                      inputMode="numeric"
                      placeholder="0"
                      min={1}
                      value={resolved?.uriAmount ? String(resolved.uriAmount) : amount}
                      readOnly={!!resolved?.uriAmount}
                      onChange={(e) => setAmount(e.target.value)}
                      className="tabular-nums"
                    />
                    <InputGroupAddon>sats</InputGroupAddon>
                    {!resolved?.uriAmount && (
                      <InputGroupAddon>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          action="muted"
                          disabled={available <= 0}
                          onClick={() => setAmount(String(available))}
                        >
                          Max
                        </Button>
                      </InputGroupAddon>
                    )}
                  </InputGroup>
                  {tooMuch ? (
                    <FieldError>You have {formatPrice(available)} available.</FieldError>
                  ) : (
                    <FieldDescription>Available: {formatPrice(available)}</FieldDescription>
                  )}
                </Field>
              </FieldGroup>

              {resolved?.pointless && (
                <Alert action="muted">
                  <AlertDescription>
                    This is your own address: sending to it would not move anything.
                  </AlertDescription>
                </Alert>
              )}

              <DialogFooter>
                <Button type="submit" size="lg" className="w-full" disabled={!canReview}>
                  Review
                </Button>
              </DialogFooter>
            </form>
          </>
        )}

        {step === "review" && resolved && (
          <>
            <DialogHeader>
              <DialogTitle>Review</DialogTitle>
              <DialogDescription>{resolved.relation}</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col items-center gap-1 py-2 text-center">
              <Amount>{formatPrice(sats)}</Amount>
            </div>
            <DetailList>
              <DetailRow label="From">Your wallet{username ? ` · ${username}` : ""}</DetailRow>
              <DetailRow label="To">{toLabel(resolved)}</DetailRow>
              {!resolved.toAccountName && (
                <DetailRow label="Address" mono>
                  {resolved.address}
                </DetailRow>
              )}
              <DetailRow label="Arrival">
                <ArrivalNote destination={resolved} />
              </DetailRow>
              {resolved.route === "onchain" && (
                <DetailRow label="Network fee">A small network fee applies</DetailRow>
              )}
            </DetailList>
            {send.error && (
              <Alert action="negative">
                <AlertDescription>
                  {send.error.message || "The transfer did not go through."} You can try again.
                </AlertDescription>
              </Alert>
            )}
            <DialogFooter className="sm:flex-col">
              <Button
                size="lg"
                className="w-full"
                loading={send.isPending}
                onClick={() => void confirm().catch(() => {})}
              >
                {send.error ? "Try again" : `Send ${formatPrice(sats)}`}
              </Button>
              <Button
                variant="ghost"
                action="muted"
                className="w-full"
                disabled={send.isPending}
                onClick={() => {
                  send.reset();
                  setStep("form");
                }}
              >
                Back
              </Button>
            </DialogFooter>
          </>
        )}

        {step === "sent" && result && (
          <>
            <DialogHeader>
              <DialogTitle className="sr-only">Sent</DialogTitle>
              <DialogDescription className="sr-only">The transfer was sent.</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col items-center gap-3 py-4 text-center" role="status">
              <span
                aria-hidden
                className="flex size-12 items-center justify-center rounded-full bg-positive/10 text-positive-text [&_svg]:size-6"
              >
                <CheckCircle2 />
              </span>
              <p className="text-sm text-muted-foreground">
                {result.destination.route === "onchain" ? "On its way" : "Sent"}
              </p>
              <Amount>{formatPrice(result.amount)}</Amount>
              <div className="flex flex-col gap-0.5">
                <p className="text-sm text-foreground">{result.destination.relation}</p>
                <Muted className="font-mono text-xs">{destinationText(result.destination)}</Muted>
                <Muted className="text-xs">
                  <ArrivalNote destination={result.destination} />
                </Muted>
              </div>
              <Muted className="text-xs">Direct transfer · no receipt</Muted>
            </div>
            <DialogFooter className="sm:flex-col">
              {onViewTransaction && (
                <Button
                  variant="outline"
                  action="muted"
                  className="w-full"
                  onClick={() => {
                    const id = result.txid;
                    onOpenChange(false);
                    onViewTransaction(id);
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
        )}
      </DialogContent>
    </Dialog>
  );
}
