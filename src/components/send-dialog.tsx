"use client";

import { useState } from "react";
import { ArrowUpRight, Bitcoin, ClipboardPaste, Link2, UserRound, Zap } from "lucide-react";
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
  FieldLabel,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Muted,
  Typography,
  toast,
} from "@tkstudio/design-system";

import { StepFooter, Stepper } from "@/components/common/step-wizard";
import { SHEET_DIALOG, Ticket, TicketRow, TicketSection } from "@/components/common/ticket";
import { SendLightningProgress, SendLightningReview } from "@/components/send-lightning";
import { ChoiceList } from "@/components/common/choice-list";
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

type Step = "method" | "destination" | "amount" | "review" | "sent";
type Method = "arkade" | "lightning" | "bitcoin";

const METHODS: Record<
  Method,
  {
    label: string;
    hint: string;
    icon: React.ReactNode;
    /** Names the second step in the stepper. */
    step: string;
    title: string;
    description: string;
    field: string;
    placeholder: string;
    unrecognized: string;
  }
> = {
  arkade: {
    label: "Arkade",
    hint: "To an Arkade wallet. Arrives in seconds.",
    icon: <ArrowUpRight />,
    step: "Address",
    title: "Where should it go?",
    description: "Paste the Arkade address to withdraw to.",
    field: "Arkade address",
    placeholder: "Paste an Arkade address",
    unrecognized: "That is not an Arkade address. Check it and try again.",
  },
  lightning: {
    label: "Lightning",
    hint: "To any Lightning wallet, with an invoice. Arrives in seconds.",
    icon: <Zap />,
    step: "Invoice",
    title: "Where should it go?",
    description:
      "Create an invoice in the wallet to withdraw to and paste it. A Lightning address works too.",
    field: "Lightning invoice",
    placeholder: "Paste an invoice",
    unrecognized: "That is not a Lightning invoice or address. Check it and try again.",
  },
  bitcoin: {
    label: "Bitcoin network",
    hint: "To any Bitcoin wallet or exchange. Arrives after the network confirms it.",
    icon: <Bitcoin />,
    step: "Address",
    title: "Where should it go?",
    description: "Paste the Bitcoin address to withdraw to.",
    field: "Bitcoin address",
    placeholder: "Paste a Bitcoin address",
    unrecognized: "That is not a Bitcoin address. Check it and try again.",
  },
};
const OFFERED: Method[] = LIGHTNING_ENABLED
  ? ["arkade", "lightning", "bitcoin"]
  : ["arkade", "bitcoin"];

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
 * Withdraw, one question at a time in one dialog: how (Arkade, Lightning, Bitcoin network), to whom, how
 * much, a review, and the outcome. An invoice states its own amount, so it goes straight to the
 * review. A direct transfer involves no smart contract, so the outcome says there is no receipt.
 */
export function SendDialog({
  children,
  onViewTransaction,
}: {
  /** Custom trigger (rendered as the dialog trigger); defaults to the Withdraw button. */
  children?: React.ReactNode;
  /** Opens the sent transaction in the activity list. */
  onViewTransaction?: (txid: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>("method");
  const [method, setMethod] = useState<Method>("arkade");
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
  const copy = METHODS[method];
  const parsedLightning = LIGHTNING_ENABLED && typed ? parseLightningDestination(typed) : null;
  const parsedAddress =
    typed && context && !parsedLightning
      ? resolveDestination(typed, context, method === "bitcoin" ? "onchain" : "arkade")
      : null;
  // What the text is for, whatever was chosen: a mismatch offers to switch instead of an error.
  const typedMethod: Method | null = parsedLightning
    ? "lightning"
    : parsedAddress
      ? parsedAddress.route === "onchain"
        ? "bitcoin"
        : "arkade"
      : null;
  const lightning = method === "lightning" ? parsedLightning : null;
  const resolved = typedMethod === method ? parsedAddress : null;
  const mismatch = typedMethod !== null && typedMethod !== method ? typedMethod : null;
  const unrecognized = !!typed && !!context && !typedMethod;
  // An invoice or a payment request states its own amount.
  const fixedSats = lightning?.kind === "invoice" ? lightning.sats : (resolved?.uriAmount ?? null);
  const sats = fixedSats ?? (amount ? Number(amount) : 0);
  // An invoice without an amount cannot be paid.
  const amountless = lightning?.kind === "invoice" && lightning.sats === null;
  // Over Lightning the fee comes on top of what the recipient gets.
  const max = lightning ? (maxInvoiceSats(available) ?? 0) : available;
  const validSats = Number.isSafeInteger(sats) && sats > 0;
  const tooMuch = validSats && sats > available;
  const isInvoice = lightning?.kind === "invoice";
  const canLeaveDestination = isInvoice
    ? validSats && !tooMuch
    : !!lightning || (!!resolved && !resolved.pointless);
  const canReview = canLeaveDestination && validSats && !tooMuch;
  // Lightning asks for the amount only when it is paid to an address.
  const asksAmount = method !== "lightning" || lightning?.kind === "address";
  const labels = ["Method", copy.step, ...(asksAmount ? ["Amount"] : []), "Review"];
  const current = step === "destination" ? 2 : step === "amount" ? 3 : labels.length;

  function reset() {
    setStep("method");
    setMethod("arkade");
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

  function choose(next: Method) {
    if (next !== method) {
      setDestination("");
      setAmount("");
    }
    setMethod(next);
    setStep("destination");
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

  function backFromReview() {
    setPlan(null);
    send.reset();
    setStep(isInvoice ? "destination" : "amount");
  }

  async function confirm() {
    if (!resolved || !validSats) return;
    const done = await send.mutateAsync({ destination: resolved, amount: sats });
    setResult(done);
    setStep("sent");
  }

  const prepareError = reviewLightning.error && (
    <Alert action="negative">
      <AlertDescription>
        {reviewLightning.error.message || "The withdrawal could not be prepared."}
      </AlertDescription>
    </Alert>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        {children ?? (
          <Button size="lg" variant="outline" action="muted">
            <ArrowUpRight />
            Withdraw
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className={SHEET_DIALOG}>
        {step !== "method" && step !== "sent" && (
          // Clear of the close button.
          <div className="flex pr-8">
            <Stepper labels={labels} current={current} ariaLabel="Withdrawal progress" />
          </div>
        )}

        {step === "method" && (
          <>
            <DialogHeader>
              <DialogTitle>Withdraw Bitcoin</DialogTitle>
              <DialogDescription>How do you want to withdraw?</DialogDescription>
            </DialogHeader>
            <ChoiceList
              options={OFFERED.map((value) => ({ value, ...METHODS[value] }))}
              onChoose={choose}
            />
          </>
        )}

        {step === "destination" && (
          <>
            <DialogHeader>
              <DialogTitle>{copy.title}</DialogTitle>
              <DialogDescription>{copy.description}</DialogDescription>
            </DialogHeader>
            <form
              className="flex flex-col gap-6"
              onSubmit={(e) => {
                e.preventDefault();
                if (!canLeaveDestination || reviewLightning.isPending) return;
                if (isInvoice) review();
                else setStep("amount");
              }}
            >
              <Field invalid={unrecognized || amountless || (isInvoice && tooMuch)}>
                <FieldLabel>{copy.field}</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    mono
                    autoFocus
                    placeholder={copy.placeholder}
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
                {unrecognized && <FieldError>{copy.unrecognized}</FieldError>}
                {amountless && (
                  <FieldError>This invoice has no amount. Ask for one with an amount.</FieldError>
                )}
                {isInvoice && tooMuch && (
                  <FieldError>
                    This invoice asks for {formatPrice(sats)}. You have {formatPrice(available)}{" "}
                    available.
                  </FieldError>
                )}
                {lightning && !amountless && !(isInvoice && tooMuch) && (
                  <div className="flex">
                    <Badge variant="soft" action="primary">
                      <Zap />
                      {isInvoice ? `Invoice for ${formatPrice(sats)}` : "Lightning address"}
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

              {mismatch && (
                <Alert action="muted">
                  <AlertDescription className="flex flex-col items-start gap-2">
                    This one is for {METHODS[mismatch].label}, not {copy.label}.
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      action="muted"
                      onClick={() => setMethod(mismatch)}
                    >
                      Withdraw with {METHODS[mismatch].label}
                    </Button>
                  </AlertDescription>
                </Alert>
              )}

              {resolved?.pointless && (
                <Alert action="muted">
                  <AlertDescription>
                    This is your own address: withdrawing to it would not move anything.
                  </AlertDescription>
                </Alert>
              )}

              {prepareError}

              <StepFooter>
                <Button
                  type="button"
                  variant="ghost"
                  action="muted"
                  disabled={reviewLightning.isPending}
                  onClick={() => {
                    reviewLightning.reset();
                    setStep("method");
                  }}
                >
                  Back
                </Button>
                <Button
                  type="submit"
                  disabled={!canLeaveDestination}
                  loading={reviewLightning.isPending}
                >
                  Continue
                </Button>
              </StepFooter>
            </form>
          </>
        )}

        {step === "amount" && (
          <>
            <DialogHeader>
              <DialogTitle>How much do you want to withdraw?</DialogTitle>
              <DialogDescription className="break-all">
                To {resolved ? destinationText(resolved) : typed.replace(/^lightning:/i, "")}
              </DialogDescription>
            </DialogHeader>
            <form
              className="flex flex-col gap-6"
              onSubmit={(e) => {
                e.preventDefault();
                if (canReview && !reviewLightning.isPending) review();
              }}
            >
              <Field invalid={tooMuch}>
                <FieldLabel>Amount</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    type="number"
                    inputMode="numeric"
                    autoFocus
                    placeholder="0"
                    min={1}
                    value={fixedSats ? String(fixedSats) : amount}
                    readOnly={!!fixedSats}
                    onChange={(e) => {
                      setAmount(e.target.value);
                      reviewLightning.reset();
                    }}
                    className="tabular-nums"
                  />
                  <InputGroupAddon>sats</InputGroupAddon>
                  {!fixedSats && (
                    <InputGroupAddon>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        action="muted"
                        disabled={max <= 0}
                        onClick={() => {
                          setAmount(String(max));
                          reviewLightning.reset();
                        }}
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
                    {fixedSats && ". The payment request sets this amount."}
                    {lightning && ". This is what arrives; the Lightning fee is added."}
                  </FieldDescription>
                )}
              </Field>

              {prepareError}

              <StepFooter>
                <Button
                  type="button"
                  variant="ghost"
                  action="muted"
                  disabled={reviewLightning.isPending}
                  onClick={() => {
                    reviewLightning.reset();
                    setStep("destination");
                  }}
                >
                  Back
                </Button>
                <Button type="submit" disabled={!canReview} loading={reviewLightning.isPending}>
                  Continue
                </Button>
              </StepFooter>
            </form>
          </>
        )}

        {step === "review" && plan && (
          <SendLightningReview
            plan={plan}
            onBack={backFromReview}
            onReviewAgain={() => {
              backFromReview();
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
                    {send.error.message || "The withdrawal did not go through."} You can try again.
                  </AlertDescription>
                </Alert>
              )}
              <Button
                size="lg"
                loading={send.isPending}
                onClick={() => void confirm().catch(() => {})}
              >
                {send.error ? "Try again" : `Withdraw ${formatPrice(sats)}`}
              </Button>
              <Button
                variant="ghost"
                action="muted"
                disabled={send.isPending}
                onClick={backFromReview}
              >
                Back
              </Button>
            </TicketSection>
          </Ticket>
        )}

        {step === "sent" && result && (
          <>
            <WalletSuccess
              title={
                result.destination.route === "onchain" ? "Withdrawal on its way" : "Withdrawal sent"
              }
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
