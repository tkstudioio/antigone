"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowDownLeft,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  ArrowUpRight,
  ExternalLink,
  HandCoins,
  RefreshCw,
  Undo2,
  WalletCards,
} from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Amount,
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Label,
  Muted,
  Skeleton,
  Switch,
} from "@tkstudio/design-system";

import { CopyText } from "@/components/common/copy-text";
import { DetailList, DetailRow } from "@/components/common/detail-row";
import { EmptyState } from "@/components/common/empty-state";
import { formatDateTime } from "@/components/common/format";
import { groupByDay, type Activity, type ActivityKind } from "@/lib/wallet/activity";
import { cn, formatPrice } from "@/lib/utils";

const ICONS: Record<ActivityKind, React.ComponentType> = {
  payout: HandCoins,
  "refund-sent": Undo2,
  self: ArrowLeftRight,
  "external-out": ArrowUpRight,
  "external-in": ArrowDownLeft,
  deposit: ArrowDownToLine,
  withdrawal: ArrowUpFromLine,
  maintenance: RefreshCw,
};

const signed = (a: Activity) => `${a.incoming ? "+" : "−"}${formatPrice(a.amount)}`;

function KindIcon({ activity }: { activity: Activity }) {
  const Icon = ICONS[activity.kind];
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-9 shrink-0 items-center justify-center rounded-md [&_svg]:size-4",
        activity.kind === "payout" || activity.kind === "deposit"
          ? "bg-positive/10 text-positive-text"
          : activity.kind === "self"
            ? "bg-primary/10 text-primary-text"
            : "bg-muted text-muted-foreground"
      )}
    >
      <Icon />
    </span>
  );
}

function ActivityRow({
  activity,
  selected,
  onOpen,
}: {
  activity: Activity;
  selected: boolean;
  onOpen: () => void;
}) {
  return (
    <li
      id={`tx-${activity.id}`}
      className={cn(
        "flex items-center gap-1 border-b border-border px-2 last:border-b-0",
        selected && "bg-muted"
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-3 py-3 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
      >
        <KindIcon activity={activity} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-sans-medium text-sm text-foreground">
            {activity.title}
          </span>
          <span className="truncate text-xs text-muted-foreground">{activity.subtitle}</span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          <span
            className={cn(
              "font-sans-medium text-sm whitespace-nowrap tabular-nums",
              activity.pending
                ? "text-muted-foreground"
                : activity.incoming
                  ? "text-positive-text"
                  : "text-foreground"
            )}
          >
            {signed(activity)}
          </span>
          {activity.pending && (
            <Badge variant="soft" action="warning">
              Pending
            </Badge>
          )}
        </span>
      </button>
      {activity.href && (
        <Button variant="ghost" action="muted" size="icon-sm" asChild>
          <Link href={activity.href} aria-label="View payment">
            <ExternalLink />
          </Link>
        </Button>
      )}
    </li>
  );
}

/** What a transaction was, who the other side is and where to look at it. */
function ActivityDetail({ activity, onClose }: { activity: Activity | null; onClose: () => void }) {
  return (
    <Dialog open={!!activity} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-md">
        {activity && (
          <>
            <DialogHeader>
              <DialogTitle>{activity.title}</DialogTitle>
              <DialogDescription>{activity.subtitle}</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col items-center gap-1 py-2">
              <Amount className={activity.incoming ? "text-positive-text" : undefined}>
                {signed(activity)}
              </Amount>
              {activity.pending && (
                <Badge variant="soft" action="warning">
                  Pending
                </Badge>
              )}
            </div>
            <DetailList>
              <DetailRow label="Status">
                {activity.pending ? "Pending: waiting for confirmation" : "Completed"}
              </DetailRow>
              <DetailRow label="Date">
                {formatDateTime(new Date(activity.createdAt).toISOString())}
              </DetailRow>
              {activity.counterparty && (
                <DetailRow
                  label={activity.incoming ? "From" : "To"}
                  mono={!activity.counterpartyIsAccount}
                >
                  {activity.counterpartyIsAccount ? (
                    `Your account ${activity.counterparty}`
                  ) : (
                    <CopyText value={activity.counterparty} label="address" />
                  )}
                </DetailRow>
              )}
              {activity.payment && (
                <DetailRow label="Payment">
                  {activity.payment.description ||
                    activity.payment.reference ||
                    activity.payment.id}
                </DetailRow>
              )}
              {/^[0-9a-f]{64}$/.test(activity.id) && (
                <DetailRow label="Transaction" mono>
                  <CopyText value={activity.id} label="transaction id" />
                </DetailRow>
              )}
            </DetailList>
            {activity.directTransfer && (
              <Muted className="text-xs">Direct transfer · no receipt</Muted>
            )}
            <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
              {activity.explorerUrl && (
                <Button variant="outline" action="muted" asChild>
                  <a href={activity.explorerUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLink />
                    View on explorer
                    <span className="sr-only">(opens in a new tab)</span>
                  </a>
                </Button>
              )}
              {activity.href && (
                <Button asChild>
                  <Link href={activity.href}>View payment</Link>
                </Button>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The wallet's activity: classified rows grouped by day, a detail dialog per row, network upkeep
 * hidden behind a switch. `selectedTx` (from `/wallet?tx=<txid>`) is scrolled to and opened.
 */
export function WalletActivity({
  activities,
  isLoading,
  isError,
  onRetry,
  selectedTx,
  onSelectTx,
  receiveAction,
}: {
  activities: Activity[];
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  selectedTx: string | null;
  onSelectTx: (txid: string | null) => void;
  /** The Receive button the empty state leads to. */
  receiveAction: React.ReactNode;
}) {
  const [showUpkeep, setShowUpkeep] = useState(false);
  const hasUpkeep = activities.some((a) => a.kind === "maintenance");
  const visible = useMemo(
    () => activities.filter((a) => showUpkeep || a.kind !== "maintenance" || a.id === selectedTx),
    [activities, showUpkeep, selectedTx]
  );
  const groups = useMemo(() => groupByDay(visible), [visible]);
  const selected = selectedTx ? (activities.find((a) => a.id === selectedTx) ?? null) : null;

  useEffect(() => {
    if (!selectedTx) return;
    document.getElementById(`tx-${selectedTx}`)?.scrollIntoView({ block: "center" });
  }, [selectedTx, visible.length]);

  return (
    <Card size="sm" className="gap-0 py-0">
      <CardHeader className="flex-row items-center justify-between gap-4 border-b border-border py-4">
        <CardTitle>Activity</CardTitle>
        {hasUpkeep && (
          <div className="flex items-center gap-2">
            <Label htmlFor="show-upkeep" className="text-xs text-muted-foreground">
              Show network upkeep
            </Label>
            <Switch id="show-upkeep" checked={showUpkeep} onCheckedChange={setShowUpkeep} />
          </div>
        )}
      </CardHeader>

      {isLoading ? (
        <div className="flex flex-col gap-3 p-5" aria-hidden>
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : isError ? (
        <div className="p-5">
          <Alert action="negative">
            <AlertTitle>Could not load your activity</AlertTitle>
            <AlertDescription>
              <div className="flex flex-col items-start gap-3">
                <p>Your balance is safe. It will refresh by itself, or you can try now.</p>
                <Button size="sm" variant="outline" action="negative" onClick={onRetry}>
                  Try again
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        </div>
      ) : visible.length === 0 ? (
        <EmptyState
          icon={<WalletCards />}
          title="Nothing here yet"
          description="Payouts, deposits and transfers will show up here as they happen."
          action={receiveAction}
        />
      ) : (
        <div className="flex flex-col">
          {groups.map((group) => (
            <section key={group.label} aria-label={group.label}>
              <h3 className="bg-muted/40 px-5 py-2 text-xs font-sans-medium tracking-wide text-muted-foreground uppercase">
                {group.label}
              </h3>
              <ul>
                {group.items.map((a) => (
                  <ActivityRow
                    key={a.id}
                    activity={a}
                    selected={a.id === selectedTx}
                    onOpen={() => onSelectTx(a.id)}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      <ActivityDetail activity={selected} onClose={() => onSelectTx(null)} />
    </Card>
  );
}
