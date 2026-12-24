"use client";

import { useState } from "react";
import { ArrowUpRight, ClipboardPaste, Link2, UserRound, Zap } from "lucide-react";
import {
  Alert,
  AlertDescription,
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
  Typography,
  toast,
} from "@tkstudio/design-system";

import { SHEET_DIALOG, Ticket, TicketRow, TicketSection } from "@/components/common/ticket";
import { SendLightningProgress, SendLightningReview } from "@/components/send-lightning";
import { WalletSuccess } from "@/components/wallet-success";
import {
  useDestinationContext,
  useSendPayment,
  useWalletBalance,
  type SendResult,
} from "@/hooks/wallet";
import { useReviewLightning, type WalletLightningPlan } from "@/hooks/wallet-lightning";
import { LIGHTNING_ENABLED } from "@/lib/lightning/config";
import { maxInvoiceSats, parseLightningDestination } from "@/lib/lightning/send";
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
  const [plan, setPlan] = useState<WalletLightningPlan | null>(null);
  const [swapId, setSwapId] = useState<string | null>(null);
  const reviewLightning = useReviewLightning();
  const send = useSendPayment();
  const balance = useWalletBalance();
  const context = useDestinationContext();
  const username = useProfileStore((s) => s.account?.username);

  const available = balance.data?.available ?? 0;
  const typed = destination.trim();
  const lightning = LIGHTNING_ENABLED && typed ? parseLightningDestination(typed) : null;
  const resolved = typed && context && !lightning ? resolveDestination(typed, context) : null;
  const unrecognized = !!typed && !resolved && !lightning;
  // An invoice or a payment request states its own amount.
  const fixedSats = lightning?.kind === "invoice" ? lightning.sats : (resolved?.uriAmount ?? null);
  const sats = fixedSats ?? (amount ? Number(amount) : 0);
  // An invoice without an amount cannot be paid: the review says so.
  const amountless = lightning?.kind === "invoice" && lightning.sats === null;
  // Over Lightning the fee comes on top of what the recipient gets.
  const max = lightning ? (maxInvoiceSats(available) ?? 0) : available;
  const validSats = Number.isSafeInteger(sats) && sats > 0;
  const tooMuch = validSats && sats > available;
  const canReview = lightning
    ? (validSats || amountless) && !tooMuch
    : !!resolved && !resolved.pointless && validSats && !tooMuch;

  function reset() {
    setStep("form");
    setDestination("");
    setAmount("");
    setResult(null);
    setPlan(null);
    setSwapId(null);
    send.reset();
    reviewLightning.reset();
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

  function review() {
    if (!lightning) return setStep("review");
    reviewLightning.mutate(
      {
        text: typed,
        sats: lightning.kind === "address" ? sats : undefined,
        balance: available,
      },
      {
        onSuccess: (priced) => {
          setPlan(priced);
          setStep("review");
        },
      }
    );
  }

  function backToForm() {
    setPlan(null);
    setStep("form");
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
          <Button size="lg" variant="outline" action="muted">
            <ArrowUpRight />
            Send
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className={SHEET_DIALOG}>
        {step === "form" && (
          <>
            <DialogHeader>
              <DialogTitle>Send Bitcoin</DialogTitle>
              <DialogDescription>
                {LIGHTNING_ENABLED
                  ? "To any Arkade, Bitcoin or Lightning wallet."
                  : "To any Arkade or Bitcoin address."}
              </DialogDescription>
            </DialogHeader>
            <form
              className="flex flex-col gap-6"
              onSubmit={(e) => {
                e.preventDefault();
                if (canReview) review();
              }}
            >
              <FieldGroup>
                <Field invalid={unrecognized}>
                  <FieldLabel>To</FieldLabel>
                  <InputGroup>
                    <InputGroupInput
                      mono
                      autoFocus
                      placeholder={
                        LIGHTNING_ENABLED ? "Address or Lightning invoice" : "Paste an address"
                      }
                      value={destination}
                      onChange={(e) => {
                        setDestination(e.target.value);
                        reviewLightning.reset();
                      }}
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
                      That is not an Arkade or Bitcoin address
                      {LIGHTNING_ENABLED && ", nor a Lightning invoice or address"}. Check it and
                      try again.
                    </FieldError>
                  )}
                  {lightning && (
                    <div className="flex">
                      <Badge variant="soft" action="primary">
                        <Zap />
                        {lightning.kind === "invoice" ? "Lightning invoice" : "Lightning address"}
                      </Badge>
                    </div>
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
                      value={amountless ? "" : fixedSats ? String(fixedSats) : amount}
                      readOnly={!!fixedSats || amountless}
                      onChange={(e) => {
                        setAmount(e.target.value);
                        reviewLightning.reset();
                      }}
                      className="tabular-nums"
                    />
                    <InputGroupAddon>sats</InputGroupAddon>
                    {!fixedSats && !amountless && (
                      <InputGroupAddon>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          action="muted"
                          disabled={max <= 0}
                          onClick={() => setAmount(String(max))}
                        >
                          Max
                        </Button>
                      </InputGroupAddon>
                    )}
                  </InputGroup>
                  {tooMuch ? (
                    <FieldError>You have {formatPrice(available)} available.</FieldError>
                  ) : (
                    <FieldDescription>
                      Available: {formatPrice(available)}
                      {lightning && ". The recipient gets this amount; the Lightning fee is added."}
                    </FieldDescription>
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

              {reviewLightning.error && (
                <Alert action="negative">
                  <AlertDescription>
                    {reviewLightning.error.message || "The payment could not be prepared."}
                  </AlertDescription>
                </Alert>
              )}

              <DialogFooter>
                <Button
                  type="submit"
                  size="lg"
                  className="w-full"
                  disabled={!canReview}
                  loading={reviewLightning.isPending}
                >
                  Review
                </Button>
              </DialogFooter>
            </form>
          </>
        )}

        {step === "review" && plan && (
          <SendLightningReview
            plan={plan}
            onBack={backToForm}
            onReviewAgain={() => {
              backToForm();
              review();
            }}
            onPaid={(id) => {
              setSwapId(id);
              setStep("sent");
            }}
          />
        )}

        {step === "sent" && plan && swapId && (
          <SendLightningProgress
            swapId={swapId}
            sats={plan.sats}
            onViewTransaction={
              onViewTransaction &&
              ((txid) => {
                onOpenChange(false);
                onViewTransaction(txid);
              })
            }
            onDone={() => onOpenChange(false)}
          />
        )}

        {step === "review" && resolved && (
          <Ticket icon={<ArrowUpRight />}>
            <TicketSection className="items-center gap-1 text-center">
              <DialogTitle className="leading-snug text-balance">
                {resolved.toAccountName ?? toLabel(resolved)}
              </DialogTitle>
              <Typography variant="figure" className="text-4xl">
                {formatPrice(sats)}
              </Typography>
              <DialogDescription>{resolved.relation}</DialogDescription>
            </TicketSection>
            <TicketSection>
              <dl className="flex flex-col gap-3">
                <TicketRow label="From">Your wallet{username ? ` · ${username}` : ""}</TicketRow>
                <TicketRow label="To">{toLabel(resolved)}</TicketRow>
                {!resolved.toAccountName && (
                  <TicketRow label="Address">
                    <span className="font-mono text-xs break-all">{resolved.address}</span>
                  </TicketRow>
                )}
                <TicketRow label="Arrival">
                  <ArrivalNote destination={resolved} />
                </TicketRow>
                {resolved.route === "onchain" && (
                  <TicketRow label="Network fee">A small network fee applies</TicketRow>
                )}
              </dl>
            </TicketSection>
            <TicketSection>
              {send.error && (
                <Alert action="negative">
                  <AlertDescription>
                    {send.error.message || "The transfer did not go through."} You can try again.
                  </AlertDescription>
                </Alert>
              )}
              <Button
                size="lg"
                loading={send.isPending}
                onClick={() => void confirm().catch(() => {})}
              >
                {send.error ? "Try again" : `Send ${formatPrice(sats)}`}
              </Button>
              <Button
                variant="ghost"
                action="muted"
                disabled={send.isPending}
                onClick={() => {
                  send.reset();
                  setStep("form");
                }}
              >
                Back
              </Button>
            </TicketSection>
          </Ticket>
        )}

        {step === "sent" && result && (
          <>
            <WalletSuccess
              title={result.destination.route === "onchain" ? "On its way" : "Sent"}
              amount={result.amount}
            >
              <p className="mt-1 text-sm text-foreground">{result.destination.relation}</p>
              <Muted className="font-mono text-xs">{destinationText(result.destination)}</Muted>
              <Muted className="text-xs">
                <ArrivalNote destination={result.destination} />
              </Muted>
              <Muted className="mt-2 text-xs">Direct transfer · no receipt</Muted>
            </WalletSuccess>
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
