"use client";

import { use, useMemo } from "react";
import { isAxiosError } from "axios";
import Link from "next/link";
import { ChevronDown, Gavel, ShieldAlert, ShieldCheck } from "lucide-react";
import { match, P } from "ts-pattern";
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
import {
  useAdminDispute,
  useDisputeCheck,
  useSubmitVerdict,
  VerdictNotRecordedError,
  type DisputeCheck,
} from "@/hooks/admin";
import type { AdminDisputeDetail as Dispute } from "@/lib/backend/query-admin-disputes";
import { outpointOf } from "@/lib/contract/coins";
import type { DisputeEnd } from "@/lib/contract/history";
import { MISMATCH_LABELS } from "@/lib/contract/verify";
import { disputeAccess, verifyDisputeReason, verifyVerdictRecord } from "@/lib/dispute-evidence";
import type { PaymentStatus } from "@/lib/payment-status";
import { formatPrice } from "@/lib/utils";

/** The gateway's view, for the header link only: the page itself decides from what it verified. */
function awaitingVerdict(d: Dispute): boolean {
  return d.status === "disputed" && !d.verdictAction;
}

/** Not for a coin put on-chain or already gone: there is no verdict to go to. */
function GoToVerdict({ dispute }: { dispute: Dispute }) {
  const check = useDisputeCheck(dispute);
  if (check.status === "verified" && (check.stranded || check.ended)) return null;
  return (
    <Button asChild variant="outline" action="muted">
      <a href="#verdict">
        <Gavel />
        Go to verdict
      </a>
    </Button>
  );
}

/** The gateway's status, except for a dispute this browser found ended: the watcher learns of it later. */
function DisputeStatus({ dispute }: { dispute: Dispute }) {
  const check = useDisputeCheck(dispute);
  const ended = check.status === "verified" ? check.ended : null;
  const status = match(ended)
    .with(null, () => dispute.status as PaymentStatus)
    .with("arbitrate", "fallback", () => "resolved" as const)
    .with("refund", "partialRefund", () => "refunded" as const)
    .exhaustive();
  return <PaymentStatusBadge status={status} />;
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
            <GoToVerdict dispute={dispute.data} />
          ) : undefined
        }
        description={
          dispute.data ? (
            <span className="flex flex-wrap items-center gap-2">
              <DisputeStatus dispute={dispute.data} />
              <span>{dispute.data.description}</span>
            </span>
          ) : undefined
        }
      />
      {match(dispute)
        // First: a refresh that failed does not take the page away.
        .with({ data: P.nonNullable }, ({ data }) => <DisputeView dispute={data} />)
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
                ? "The link is wrong, or nobody disputed this payment."
                : "Reload the page to try again."}
            </AlertDescription>
          </Alert>
        ))
        .otherwise(() => null)}
    </>
  );
}

function VerdictSigned({ body }: { body: { buyerAmount: number; txid: string } }) {
  return (
    <Alert action="positive">
      <AlertTitle>Verdict signed</AlertTitle>
      <AlertDescription>
        Buyer {formatPrice(body.buyerAmount)}, transaction{" "}
        <span className="font-mono text-xs break-all">{body.txid}</span>
      </AlertDescription>
    </Alert>
  );
}

/** The verdict was sent but its record did not reach the gateway: only the record is sent again. */
function VerdictNotRecorded({
  dispute,
  submit,
}: {
  dispute: Dispute;
  submit: ReturnType<typeof useSubmitVerdict>;
}) {
  const { error } = submit;
  if (!(error instanceof VerdictNotRecordedError)) return null;
  const { txid, buyerAmount, message } = error;
  return (
    <Alert action="negative">
      <AlertTitle>The verdict is on the operator but not recorded</AlertTitle>
      <AlertDescription>
        <div className="flex flex-col gap-2">
          <p className="font-mono text-xs break-all">{txid}</p>
          <p>{message}</p>
          <Button
            size="sm"
            className="self-start"
            onClick={() => submit.mutate({ dispute, buyerAmount, txid })}
          >
            Retry recording
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

const ENDED_TEXT: Record<DisputeEnd, string> = {
  arbitrate: "The disputed funds were split by a verdict signed with your key.",
  fallback:
    "Nobody decided before the deadline: the disputed funds went back to the buyer, minus the gateway fee.",
  refund: "The merchant gave the whole payment back to the buyer, without a verdict.",
  partialRefund:
    "The merchant and the buyer agreed on how to split the disputed funds, without a verdict.",
};

/** What this browser established about the dispute, and what is still only the gateway's word. */
function CheckBanner({ check }: { check: DisputeCheck }) {
  return match(check)
    .with({ status: "verified" }, ({ coin, stranded, ended, coinError, proven }) =>
      coin ? (
        <Alert action="positive" icon={<ShieldCheck />}>
          <AlertTitle>Checked in this browser</AlertTitle>
          <AlertDescription>
            The contract names your key and this payment, and {formatPrice(coin.value)} are held in
            it on the network. Names and the description are the gateway&apos;s words.
          </AlertDescription>
        </Alert>
      ) : ended ? (
        <Alert action="muted" icon={<ShieldCheck />}>
          <AlertTitle>This dispute is closed</AlertTitle>
          <AlertDescription>
            {ENDED_TEXT[ended]} This browser read it from the network: there is nothing left to
            decide. Names and the description are the gateway&apos;s words.
          </AlertDescription>
        </Alert>
      ) : stranded ? (
        <Alert action="warning" icon={<ShieldAlert />}>
          <AlertTitle>The disputed funds were put on-chain: no verdict can move them</AlertTitle>
          <AlertDescription>
            {formatPrice(stranded.value)} left Arkade for the Bitcoin blockchain, which anybody can
            force. Only the merchant and the buyer can move them now, by signing together: use the
            conversation below to help them agree.
          </AlertDescription>
        </Alert>
      ) : proven ? (
        <Alert action="muted" icon={<ShieldCheck />}>
          <AlertTitle>The disputed funds have moved on</AlertTitle>
          <AlertDescription>
            They were in this contract on the network, so its keys are those of a real payment, but
            there is nothing left to decide on.
          </AlertDescription>
        </Alert>
      ) : coinError ? (
        <Alert action="warning" icon={<ShieldAlert />}>
          <AlertTitle>The contract is consistent, but no disputed funds were found</AlertTitle>
          <AlertDescription>
            {coinError}. Without them nothing proves that the buyer and the merchant shown here are
            real: the gateway could have made them up. There is nothing to decide on.
          </AlertDescription>
        </Alert>
      ) : (
        <Alert action="muted">
          <AlertTitle>Reading the disputed funds from the network…</AlertTitle>
        </Alert>
      )
    )
    .with({ status: "blocked" }, ({ mismatches }) => (
      <Alert action="negative" icon={<ShieldAlert />}>
        <AlertTitle>This dispute did not pass the check</AlertTitle>
        <AlertDescription>
          <p>Do not rely on anything on this page. What did not match:</p>
          <ul className="list-disc pl-4">
            {mismatches.map((m) => (
              <li key={m}>{MISMATCH_LABELS[m] ?? m}</li>
            ))}
          </ul>
        </AlertDescription>
      </Alert>
    ))
    .with({ status: "error" }, ({ detail }) => (
      <Alert action="warning" icon={<ShieldAlert />}>
        <AlertTitle>Not checked yet</AlertTitle>
        <AlertDescription>
          {detail} Until it is, everything here is only what the gateway says. Reload to try again.
        </AlertDescription>
      </Alert>
    ))
    .with({ status: "locked" }, () => (
      <Alert action="warning">
        <AlertTitle>Unlock your key to check this dispute</AlertTitle>
        <AlertDescription>
          Until then everything here is only what the gateway says.
        </AlertDescription>
      </Alert>
    ))
    .with({ status: "identity-mismatch" }, () => (
      <Alert action="negative">
        <AlertTitle>Identity mismatch</AlertTitle>
        <AlertDescription>
          The unlocked key is not the signed-in account&apos;s: nothing here can be checked.
        </AlertDescription>
      </Alert>
    ))
    .with({ status: "no-contract" }, () => (
      <Alert action="warning">
        <AlertTitle>This payment has no contract</AlertTitle>
        <AlertDescription>There is nothing to check or to decide on.</AlertDescription>
      </Alert>
    ))
    .with({ status: "loading" }, () => (
      <Alert action="muted">
        <AlertTitle>Checking the contract in this browser…</AlertTitle>
      </Alert>
    ))
    .exhaustive();
}

/**
 * The buyer's reason. Shown as evidence only from the body signed by the buyer key of the VERIFIED
 * contract for this very payment, and as the buyer's only when that contract is `proven` to be a real
 * one; anything else is labelled as the gateway's claim.
 */
function ReasonCard({
  dispute: d,
  buyerPk,
  proven,
}: {
  dispute: Dispute;
  buyerPk: string | null;
  proven: boolean;
}) {
  const signed = useMemo(
    () => (buyerPk ? verifyDisputeReason(d.disputeAction, buyerPk, d.id) : null),
    [d.disputeAction, d.id, buyerPk]
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Buyer&apos;s reason</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {signed?.ok ? (
          <>
            <p className="text-sm whitespace-pre-wrap">{signed.body.reason}</p>
            {proven ? (
              <p className="flex items-center gap-1 text-xs text-positive-text">
                <ShieldCheck className="size-3 shrink-0" aria-hidden />
                Signed by the buyer of this payment
              </p>
            ) : (
              <p className="flex items-center gap-1 text-xs text-warning-text">
                <ShieldAlert className="size-3 shrink-0" aria-hidden />
                Signed by the key in the contract shown, which is not proven to be a real
                buyer&apos;s
              </p>
            )}
          </>
        ) : !d.disputeReason && !d.disputeAction ? (
          <p className="text-sm text-muted-foreground">No reason was recorded.</p>
        ) : (
          <>
            <Alert action="warning" icon={<ShieldAlert />}>
              <AlertTitle>
                {signed ? "This is not proven to be the buyer's" : "Not checked"}
              </AlertTitle>
              <AlertDescription>
                {signed
                  ? `${signed.reason}. The text below is only what the gateway says.`
                  : "The text below is only what the gateway says until the contract is checked."}
              </AlertDescription>
            </Alert>
            <p className="text-sm whitespace-pre-wrap text-muted-foreground">
              {d.disputeReason ?? "—"}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function DisputeView({ dispute: d }: { dispute: Dispute }) {
  const key = useMerchantKey();
  const check = useDisputeCheck(d);
  const submit = useSubmitVerdict(d.id);
  const verified = check.status === "verified" ? check.verified : null;
  const coin = check.status === "verified" ? check.coin : null;
  const params = verified?.params ?? null;
  const verdict = useMemo(
    () => (key ? verifyVerdictRecord(d.verdictAction, key.pubkey, d.id) : null),
    [d.verdictAction, d.id, key]
  );
  const access = disputeAccess({
    verified: params !== null,
    proven: check.status === "verified" && check.proven,
    coinLive: coin !== null,
    stranded: check.status === "verified" && check.stranded !== null,
    ended: check.status === "verified" && check.ended !== null,
    verdictSigned: verdict?.ok ?? false,
    status: d.status,
  });
  // From the contract once verified; until then the gateway's values, marked as such.
  const facts = {
    merchantPk: params?.merchantPk ?? d.merchantPubkey,
    buyerPk: params?.buyerPk ?? d.buyerPubkey,
    amount: params?.amount ?? d.amount,
    fee: params?.fee ?? d.fee,
    arbitrateBy: params ? new Date(params.arbitrateBy * 1000).toISOString() : d.arbitrateBy,
    coin: coin ? outpointOf(coin) : verified ? null : d.coinOutpoint,
    coinValue: coin ? coin.value : verified ? null : d.coinValue,
  };
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="flex min-w-0 flex-col gap-6">
        <PaymentFlags
          payment={{
            ...d,
            status: d.status as PaymentStatus,
            paidAmount: d.coinValue,
            audience: "admin",
          }}
        />

        <CheckBanner check={check} />

        <ReasonCard
          dispute={d}
          buyerPk={params?.buyerPk ?? null}
          proven={access.trust === "proven"}
        />

        {verdict?.ok ? (
          <VerdictSigned body={verdict.body} />
        ) : (
          <VerdictNotRecorded dispute={d} submit={submit} />
        )}
        {d.verdictAction && verdict && !verdict.ok ? (
          <Alert action="negative" icon={<ShieldAlert />}>
            <AlertTitle>The gateway shows a verdict you did not sign</AlertTitle>
            <AlertDescription>{verdict.reason}. It is ignored.</AlertDescription>
          </Alert>
        ) : null}

        {verdict?.ok && coin ? (
          <Alert action="warning" icon={<ShieldAlert />}>
            <AlertTitle>The disputed funds are still there</AlertTitle>
            <AlertDescription>
              A verdict of yours is recorded, but the network still shows {formatPrice(coin.value)}{" "}
              in the disputed contract: it did not settle this. Decide before the deadline, or it
              goes back to the buyer.
            </AlertDescription>
          </Alert>
        ) : null}

        {params && access.chat ? (
          // Both keys from the verified contract; the arbiter side is this browser's pinned key.
          <DisputeChatThread
            paymentId={d.id}
            privateKey={key?.privateKey ?? null}
            merchant={params.merchantPk}
            buyer={params.buyerPk}
            arbiter={key?.pubkey ?? ""}
          />
        ) : (
          <Alert action="muted">
            <AlertTitle>Messages with the buyer and the merchant</AlertTitle>
            <AlertDescription>
              The conversation opens once this browser has found the disputed funds on the network:
              until then the keys it would be encrypted to are not proven to be theirs.
            </AlertDescription>
          </Alert>
        )}

        {/* The evidence (reason, chat) comes first; the decision follows it. */}
        {params && access.verdictForm && (
          <AdminVerdictForm
            dispute={d}
            params={params}
            coinValue={coin?.value ?? null}
            submit={submit}
          />
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-6">
        <Card size="sm">
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">
              Payment
              <Badge variant="soft" action={access.trust === "proven" ? "positive" : "warning"}>
                {match(access.trust)
                  .with("proven", () => "From the checked contract")
                  .with("consistent", () => "Consistent, not proven")
                  .with("claimed", () => "As the gateway says")
                  .exhaustive()}
              </Badge>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="flex flex-col gap-4">
              <Fact label="Merchant">
                <Link
                  href={`/admin/merchants?search=${encodeURIComponent(facts.merchantPk)}`}
                  className="font-sans-medium underline-offset-4 hover:underline"
                >
                  {d.merchantName}
                </Link>
                <CopyText value={facts.merchantPk} label="merchant key" className="flex" />
              </Fact>
              <Fact label="Buyer">
                {facts.buyerPk ? (
                  <CopyText value={facts.buyerPk} label="buyer key" className="flex" />
                ) : (
                  "—"
                )}
              </Fact>
              <div className="grid grid-cols-3 gap-3">
                <Fact label="Amount">
                  <span className="tabular-nums">{formatPrice(facts.amount)}</span>
                </Fact>
                <Fact label="Fee">
                  <span className="tabular-nums">{formatPrice(facts.fee)}</span>
                </Fact>
                <Fact label="Coin">
                  <span className="tabular-nums">
                    {facts.coinValue === null ? "—" : formatPrice(facts.coinValue)}
                  </span>
                </Fact>
              </div>
              <Fact label="Coin outpoint">
                {facts.coin ? (
                  <CopyText value={facts.coin} label="coin outpoint" className="flex" />
                ) : (
                  "—"
                )}
              </Fact>
              <Fact label="Arbitration deadline">
                <span className="flex flex-wrap items-center gap-2">
                  <span>{formatDateTime(facts.arbitrateBy)}</span>
                  {!access.closed && (
                    <Badge variant="soft" action={timeLeftAction(facts.arbitrateBy)}>
                      {timeLeft(facts.arbitrateBy)}
                    </Badge>
                  )}
                </span>
              </Fact>
              <Fact label="Last updated">{formatDateTime(d.disputedAt)}</Fact>
            </dl>
          </CardContent>
        </Card>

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
                {!params && (
                  <Alert action="muted">
                    <AlertTitle>Stored by the gateway</AlertTitle>
                    <AlertDescription>Not checked in this browser.</AlertDescription>
                  </Alert>
                )}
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
