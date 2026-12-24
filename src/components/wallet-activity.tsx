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
  Zap,
} from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Label,
  Muted,
  Skeleton,
  Switch,
  Typography,
} from "@tkstudio/design-system";

import { CopyButton } from "@/components/common/copy-button";
import { EmptyState } from "@/components/common/empty-state";
import { formatDateTime } from "@/components/common/format";
import {
  Medallion,
  SHEET_DIALOG,
  Ticket,
  TicketRow,
  TicketSection,
} from "@/components/common/ticket";
import {
  groupByDay,
  shortenAddress,
  type Activity,
  type ActivityKind,
} from "@/lib/wallet/activity";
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
  "lightning-out": Zap,
  "lightning-in": Zap,
  "lightning-returned": Undo2,
};

const signed = (a: Activity) => `${a.incoming ? "+" : "−"}${formatPrice(a.amount)}`;

function KindIcon({ activity }: { activity: Activity }) {
  const Icon = ICONS[activity.kind];
  return (
    <Medallion
      className={cn(
        (activity.kind === "payout" || activity.kind === "deposit") &&
          "bg-positive/10 text-positive-text",
        (activity.kind === "maintenance" ||
          activity.kind === "external-out" ||
          activity.kind === "lightning-out") &&
          "bg-muted text-muted-foreground"
      )}
    >
      <Icon />
    </Medallion>
  );
}

/** A long id or address on one line, with the whole value on hover and in the clipboard. */
function ShortValue({ value, label }: { value: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className="font-mono text-xs" title={value}>
        {shortenAddress(value, 10, 8)}
      </span>
      <CopyButton value={value} label={`Copy ${label}`} className="-my-2 -mr-2" />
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
      className="flex items-center gap-1 border-b border-border py-1 last:border-b-0"
    >
      <button
        type="button"
        onClick={onOpen}
        className={cn(
          "-mx-2 flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-3 text-left transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
          selected && "bg-muted"
        )}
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
              "font-sans-semibold text-sm whitespace-nowrap tabular-nums",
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

/** What a transaction was, who the other side is and where to look at it, on a paper ticket. */
function ActivityDetail({ activity, onClose }: { activity: Activity | null; onClose: () => void }) {
  const Icon = activity ? ICONS[activity.kind] : null;
  return (
    <Dialog open={!!activity} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={SHEET_DIALOG}>
        {activity && Icon && (
          <Ticket icon={<Icon />}>
            <TicketSection className="items-center gap-1 text-center">
              <DialogTitle className="leading-snug text-balance">{activity.title}</DialogTitle>
              <Typography
                variant="figure"
                className={cn("text-3xl", activity.incoming && "text-positive-text")}
              >
                {signed(activity)}
              </Typography>
              <DialogDescription className="break-words">{activity.subtitle}</DialogDescription>
              <Badge
                variant="outline"
                action={activity.pending ? "warning" : "primary"}
                className="mt-2"
              >
                {activity.pending ? "Pending" : "Completed"}
              </Badge>
            </TicketSection>
            <TicketSection>
              <dl className="flex flex-col gap-3">
                <TicketRow label="Date & time">
                  {formatDateTime(new Date(activity.createdAt).toISOString())}
                </TicketRow>
                {activity.counterparty && (
                  <TicketRow label={activity.incoming ? "From" : "To"}>
                    {activity.counterpartyIsAccount ? (
                      `Your account ${activity.counterparty}`
                    ) : (
                      <ShortValue
                        value={activity.counterparty}
                        label={activity.lightning ? "invoice or address" : "address"}
                      />
                    )}
                  </TicketRow>
                )}
                {activity.lightning && (
                  <>
                    <TicketRow label="Recipient gets">
                      {formatPrice(activity.lightning.sats)}
                    </TicketRow>
                    <TicketRow label="Lightning fee">
                      {formatPrice(activity.lightning.feeSats)}
                    </TicketRow>
                  </>
                )}
                {activity.payment && (
                  <TicketRow label="Payment">
                    {activity.payment.description ||
                      activity.payment.reference ||
                      activity.payment.id}
                  </TicketRow>
                )}
                {/^[0-9a-f]{64}$/.test(activity.id) && (
                  <TicketRow label="Transaction">
                    <ShortValue value={activity.id} label="transaction id" />
                  </TicketRow>
                )}
              </dl>
              {activity.directTransfer && (
                <Muted className="text-xs">Direct transfer · no receipt</Muted>
              )}
            </TicketSection>
            {(activity.explorerUrl || activity.href) && (
              <TicketSection>
                {activity.href && (
                  <Button size="lg" asChild>
                    <Link href={activity.href}>View payment</Link>
                  </Button>
                )}
                {activity.explorerUrl && (
                  <Button variant="outline" action="muted" size="lg" asChild>
                    <a href={activity.explorerUrl} target="_blank" rel="noopener noreferrer">
                      <ExternalLink />
                      View on explorer
                      <span className="sr-only">(opens in a new tab)</span>
                    </a>
                  </Button>
                )}
              </TicketSection>
            )}
          </Ticket>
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
}: {
  activities: Activity[];
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  selectedTx: string | null;
  onSelectTx: (txid: string | null) => void;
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
    <Card size="sm" role="region" aria-labelledby="wallet-activity">
      <CardContent className="flex flex-col gap-4">
        <div className="flex min-h-6 items-center justify-between gap-4">
          <h2 id="wallet-activity" className="font-sans-semibold text-base text-heading">
            Activity
          </h2>
          {hasUpkeep && (
            <div className="flex items-center gap-2">
              <Label htmlFor="show-upkeep" className="text-xs text-muted-foreground">
                Show network upkeep
              </Label>
              <Switch id="show-upkeep" checked={showUpkeep} onCheckedChange={setShowUpkeep} />
            </div>
          )}
        </div>

        {isLoading ? (
          <div className="flex flex-col gap-3" aria-hidden>
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : isError ? (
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
        ) : visible.length === 0 ? (
          <EmptyState
            icon={<WalletCards />}
            title="Nothing here yet"
            description="Press Receive to add Bitcoin. Your payouts will show up here too."
          />
        ) : (
          <div className="flex flex-col gap-3">
            {groups.map((group) => (
              <section key={group.label} aria-label={group.label}>
                <h3 className="pb-1 text-sm text-muted-foreground">{group.label}</h3>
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
      </CardContent>
    </Card>
  );
}
