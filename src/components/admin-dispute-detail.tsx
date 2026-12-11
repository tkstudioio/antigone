"use client";

import { use } from "react";
import Link from "next/link";
import { isAxiosError } from "axios";
import { ArrowLeft } from "lucide-react";
import { match } from "ts-pattern";

import { timeLeft } from "@/components/admin-disputes-table";
import { DisputeChatThread } from "@/components/dispute-chat-thread";
import { PaymentFlags, PaymentStatusBadge } from "@/components/payment-status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AdminVerdictForm } from "@/components/admin-verdict-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { H1 } from "@/components/ui/typography";
import { useMerchantKey } from "@/hooks/accounts";
import { useAdminDispute } from "@/hooks/admin";
import type { AdminDisputeDetail as Dispute } from "@/lib/backend/query-admin-disputes";
import type { PaymentStatus } from "@/lib/payment-status";
import { formatPrice } from "@/lib/utils";

const formatDate = (value: string | null) =>
  value ? new Date(value).toLocaleString("en-US") : "—";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[12rem_1fr]">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm break-words">{children}</dd>
    </div>
  );
}

export function AdminDisputeDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const dispute = useAdminDispute(id);

  return (
    <div className="space-y-6">
      <Button variant="ghost" action="muted" size="sm" asChild>
        <Link href="/admin/disputes">
          <ArrowLeft />
          Disputes
        </Link>
      </Button>
      {match(dispute)
        .with({ isPending: true }, () => <Skeleton className="h-96 w-full" />)
        .with({ isError: true }, ({ error }) => (
          <Alert action="negative">
            <AlertTitle>
              {isAxiosError(error) && error.response?.status === 404
                ? "Dispute not found"
                : "Could not load this dispute"}
            </AlertTitle>
          </Alert>
        ))
        .with({ isSuccess: true }, ({ data }) => <DisputeView dispute={data} />)
        .otherwise(() => null)}
    </div>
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
    <>
      <div className="space-y-2">
        <H1 className="text-3xl">{d.description}</H1>
        <div className="flex flex-wrap items-center gap-2">
          <PaymentStatusBadge status={d.status as PaymentStatus} />
          <span className="font-mono text-xs text-muted-foreground">{d.id}</span>
        </div>
      </div>

      <PaymentFlags flags={d.flags} />

      {/* ponytail: no verification badge. verifyPaymentContract needs the buyer's browser inputs
          (own key, entered refund address, registration time) which the admin lacks, so the stored
          parameters are shown read-only and marked as the gateway's claim. */}
      <Alert action="muted">
        <AlertTitle>Not verified in this browser</AlertTitle>
        <AlertDescription>
          These are the contract parameters the gateway stored. Re-checking them against the
          buyer&apos;s and merchant&apos;s own inputs happens in their browsers; the verdict form
          below re-derives the contract and reads the coin from the operator before it signs.
        </AlertDescription>
      </Alert>

      <Card>
        <CardHeader>
          <CardTitle>Dispute</CardTitle>
          <CardDescription>What the gateway reports.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="space-y-3">
            <Row label="Merchant">
              {d.merchantName}{" "}
              <span className="font-mono text-xs text-muted-foreground">{d.merchantPubkey}</span>
            </Row>
            <Row label="Buyer">
              <span className="font-mono text-xs">{d.buyerPubkey ?? "—"}</span>
            </Row>
            <Row label="Amount">{formatPrice(d.amount)}</Row>
            <Row label="Gateway fee">{formatPrice(d.fee)}</Row>
            <Row label="Coin value">{d.coinValue === null ? "—" : formatPrice(d.coinValue)}</Row>
            <Row label="Coin">
              <span className="font-mono text-xs">{d.coinOutpoint ?? "—"}</span>
            </Row>
            <Row label="Contract address">
              <span className="font-mono text-xs">{d.contractAddress ?? "—"}</span>
            </Row>
            <Row label="Last updated">{formatDate(d.disputedAt)}</Row>
            <Row label="Arbitration deadline (T2)">
              {formatDate(d.arbitrateBy)} ({timeLeft(d.arbitrateBy)})
            </Row>
          </dl>
        </CardContent>
      </Card>

      {d.verdictAction ? <VerdictSigned action={d.verdictAction} /> : null}
      {d.status === "disputed" && d.coinValue !== null && !d.verdictAction && (
        <AdminVerdictForm dispute={d} />
      )}

      <Card>
        <CardHeader>
          <CardTitle>Buyer&apos;s reason</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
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

      <Card>
        <CardHeader>
          <CardTitle>Contract parameters</CardTitle>
          <CardDescription>As stored at registration; not verified here.</CardDescription>
        </CardHeader>
        <CardContent>
          <pre className="overflow-x-auto text-xs">
            {d.contractParams ? JSON.stringify(d.contractParams, null, 2) : "No contract yet."}
          </pre>
        </CardContent>
      </Card>

      {d.buyerPubkey ? (
        // The merchant and buyer keys are the gateway's claim here (the arbiter cannot verify the
        // contract); the arbiter side is this browser's pinned key.
        <DisputeChatThread
          paymentId={d.id}
          privateKey={key?.privateKey ?? null}
          merchant={d.merchantPubkey}
          buyer={d.buyerPubkey}
        />
      ) : (
        <Alert action="muted">
          <AlertTitle>No chat yet</AlertTitle>
          <AlertDescription>No buyer registered for this payment.</AlertDescription>
        </Alert>
      )}
    </>
  );
}
