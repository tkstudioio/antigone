"use client";

import { use } from "react";
import { isAxiosError } from "axios";
import Link from "next/link";
import { ChevronDown, Gavel } from "lucide-react";
import { match } from "ts-pattern";
import {
  Alert,
  Badge,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Skeleton,
} from "@tkstudio/design-system";

import { AdminVerdictForm } from "@/components/admin-verdict-form";
import { CopyText } from "@/components/common/copy-text";
import { timeLeft, timeLeftAction } from "@/components/admin-disputes-table";
import { DisputeChatThread } from "@/components/dispute-chat-thread";
import { PageHeader } from "@/components/page-header";
import { PaymentFlags, PaymentStatusBadge } from "@/components/payment-status-badge";
import { useMerchantKey } from "@/hooks/accounts";
import { formatDateTime } from "@/components/common/format";
import { useAdminDispute } from "@/hooks/admin";
import type { AdminDisputeDetail as Dispute } from "@/lib/backend/query-admin-disputes";
import type { PaymentStatus } from "@/lib/payment-status";
import { formatPrice } from "@/lib/utils";

/** The verdict form is shown for a disputed payment whose coin is known and has no verdict yet. */
function awaitingVerdict(d: Dispute): boolean {
  return d.status === "disputed" && d.coinValue !== null && !d.verdictAction;
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm text-foreground">{children}</dd>
    </div>
  );
}

export function AdminDisputeDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const dispute = useAdminDispute(id);

  return (
    <>
      <PageHeader
        back={{ href: "/admin/disputes", label: "Disputes" }}
        title={
          dispute.data
            ? `Dispute · ${dispute.data.merchantName} · ${formatPrice(dispute.data.amount)}`
            : "Dispute"
        }
        actions={
          dispute.data && awaitingVerdict(dispute.data) ? (
            <Button asChild variant="outline" action="muted">
              <a href="#verdict">
                <Gavel />
                Go to verdict
              </a>
            </Button>
          ) : undefined
        }
        description={
          dispute.data ? (
            <span className="flex flex-wrap items-center gap-2">
              <PaymentStatusBadge status={dispute.data.status as PaymentStatus} />
              <span>{dispute.data.description}</span>
            </span>
          ) : undefined
        }
      />
      {match(dispute)
        .with({ isPending: true }, () => <Skeleton className="h-96 w-full" />)
        .with({ isError: true }, ({ error }) => (
          <Alert action="negative">
            <AlertTitle>
              {isAxiosError(error) && error.response?.status === 404
                ? "Dispute not found"
                : "Could not load this dispute"}
            </AlertTitle>
            <AlertDescription>
              {isAxiosError(error) && error.response?.status === 404
                ? "It may have been resolved, or the link is wrong."
                : "Reload the page to try again."}
            </AlertDescription>
          </Alert>
        ))
        .with({ isSuccess: true }, ({ data }) => <DisputeView dispute={data} />)
        .otherwise(() => null)}
    </>
  );
}

function VerdictSigned({ action }: { action: NonNullable<Dispute["verdictAction"]> }) {
  let body: { buyerAmount?: number; txid?: string } = {};
  try {
    body = JSON.parse(action.body ?? "{}") as typeof body;
  } catch {
    // an unreadable record is shown without details
  }
  return (
    <Alert action="positive">
      <AlertTitle>Verdict signed</AlertTitle>
      <AlertDescription>
        Buyer {typeof body.buyerAmount === "number" ? formatPrice(body.buyerAmount) : "—"}
        {body.txid && (
          <>
            , transaction <span className="font-mono text-xs break-all">{body.txid}</span>
          </>
        )}
      </AlertDescription>
    </Alert>
  );
}

function DisputeView({ dispute: d }: { dispute: Dispute }) {
  const key = useMerchantKey();
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="flex min-w-0 flex-col gap-6">
        <PaymentFlags
          payment={{ ...d, status: d.status as PaymentStatus, paidAmount: d.coinValue }}
        />

        <Card>
          <CardHeader>
            <CardTitle>Buyer&apos;s reason</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {d.disputeReason ? (
              <>
                <p className="text-sm whitespace-pre-wrap">{d.disputeReason}</p>
                <p className="font-mono text-xs break-all text-muted-foreground">
                  Signed by {d.disputeAction?.pubkey ?? "unknown"}
                </p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">No reason was recorded.</p>
            )}
          </CardContent>
        </Card>

        {d.verdictAction ? <VerdictSigned action={d.verdictAction} /> : null}

        {d.buyerPubkey ? (
          // The merchant and buyer keys are the gateway's claim here (the arbiter cannot verify the
          // contract); the arbiter is the key unlocked here, which must also be the pinned one.
          <DisputeChatThread
            paymentId={d.id}
            privateKey={key?.privateKey ?? null}
            merchant={d.merchantPubkey}
            buyer={d.buyerPubkey}
            arbiter={key?.pubkey ?? ""}
          />
        ) : (
          <Alert action="muted">
            <AlertTitle>No chat yet</AlertTitle>
            <AlertDescription>No buyer registered for this payment.</AlertDescription>
          </Alert>
        )}

        {/* The evidence (reason, chat) comes first; the decision follows it. */}
        {awaitingVerdict(d) && <AdminVerdictForm dispute={d} />}
      </div>

      <div className="flex min-w-0 flex-col gap-6">
        <Card size="sm">
          <CardHeader>
            <CardTitle>Payment</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="flex flex-col gap-4">
              <Fact label="Merchant">
                <Link
                  href={`/admin/merchants?search=${encodeURIComponent(d.merchantPubkey)}`}
                  className="font-sans-medium underline-offset-4 hover:underline"
                >
                  {d.merchantName}
                </Link>
                <CopyText value={d.merchantPubkey} label="merchant key" className="flex" />
              </Fact>
              <Fact label="Buyer">
                {d.buyerPubkey ? (
                  <CopyText value={d.buyerPubkey} label="buyer key" className="flex" />
                ) : (
                  "—"
                )}
              </Fact>
              <div className="grid grid-cols-3 gap-3">
                <Fact label="Amount">
                  <span className="tabular-nums">{formatPrice(d.amount)}</span>
                </Fact>
                <Fact label="Fee">
                  <span className="tabular-nums">{formatPrice(d.fee)}</span>
                </Fact>
                <Fact label="Coin">
                  <span className="tabular-nums">
                    {d.coinValue === null ? "—" : formatPrice(d.coinValue)}
                  </span>
                </Fact>
              </div>
              <Fact label="Coin outpoint">
                {d.coinOutpoint ? (
                  <CopyText value={d.coinOutpoint} label="coin outpoint" className="flex" />
                ) : (
                  "—"
                )}
              </Fact>
              <Fact label="Arbitration deadline">
                <span className="flex flex-wrap items-center gap-2">
                  <span>{formatDateTime(d.arbitrateBy)}</span>
                  <Badge variant="soft" action={timeLeftAction(d.arbitrateBy)}>
                    {timeLeft(d.arbitrateBy)}
                  </Badge>
                </span>
              </Fact>
              <Fact label="Last updated">{formatDateTime(d.disputedAt)}</Fact>
            </dl>
          </CardContent>
        </Card>

        {/* ponytail: no verification badge. verifyPaymentContract needs the buyer's browser inputs
            (own key, entered refund address, registration time) which the admin lacks, so the
            stored parameters are shown read-only and marked as the gateway's claim. */}
        <Card size="sm">
          <Collapsible>
            <CardHeader>
              <CollapsibleTrigger asChild>
                <Button
                  variant="ghost"
                  action="muted"
                  size="sm"
                  className="-ml-3 justify-between self-stretch"
                >
                  Technical details
                  <ChevronDown />
                </Button>
              </CollapsibleTrigger>
            </CardHeader>
            <CollapsibleContent>
              <CardContent className="flex flex-col gap-4 pt-4">
                <Alert action="muted">
                  <AlertTitle>Stored by the gateway</AlertTitle>
                  <AlertDescription>
                    Not checked here: the verdict re-derives the contract and reads the coin from
                    the operator before it signs.
                  </AlertDescription>
                </Alert>
                {d.contractAddress && (
                  <div className="flex flex-col gap-0.5">
                    <span className="text-xs text-muted-foreground">Contract address</span>
                    <CopyText value={d.contractAddress} label="contract address" className="flex" />
                  </div>
                )}
                <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">
                  {d.contractParams
                    ? JSON.stringify(d.contractParams, null, 2)
                    : "No contract yet."}
                </pre>
              </CardContent>
            </CollapsibleContent>
          </Collapsible>
        </Card>
      </div>
    </div>
  );
}
