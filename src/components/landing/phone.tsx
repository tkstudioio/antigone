import { cn } from "@/lib/utils";

type Props = {
  children: React.ReactNode;
  className?: string;
};

/** A drawn phone: the frame for the illustrative app screens of the landing page. */
export function Phone({ children, className }: Props) {
  return (
    <div
      aria-hidden
      className={cn(
        "relative w-64 shrink-0 rounded-[2.25rem] border-2 border-foreground/80 bg-card p-2 shadow-[0_24px_60px_-24px_var(--primary)]",
        className
      )}
    >
      <span className="absolute top-3.5 left-1/2 h-4 w-20 -translate-x-1/2 rounded-full bg-foreground/85" />
      <div className="flex min-h-[29rem] flex-col rounded-[1.75rem] border border-dashed bg-background px-4 pt-10 pb-4">
        {children}
      </div>
    </div>
  );
}

/** One "label … value" line of a screen. */
export function PhoneRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-b border-dashed py-2 last:border-b-0">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="font-mono text-[0.7rem]">{value}</span>
    </div>
  );
}

/** The main button of a screen. */
export function PhoneButton({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-auto rounded-sm bg-primary py-2.5 text-center text-sm font-semibold text-primary-foreground">
      {children}
    </div>
  );
}

/** A big amount in sats, as a screen shows it. */
export function PhoneAmount({ sats, className }: { sats: number; className?: string }) {
  return (
    <p className={cn("text-center text-3xl font-bold tracking-tight", className)}>
      {sats.toLocaleString("en-US")} <span className="text-base font-medium">sats</span>
    </p>
  );
}

// A fixed pattern that reads as a QR code; it encodes nothing
const QR_SIZE = 21;
function isDark(x: number, y: number) {
  const finder = (cx: number, cy: number) => {
    const d = Math.max(Math.abs(x - cx), Math.abs(y - cy));
    return d <= 3 ? d !== 2 : null;
  };
  for (const [cx, cy] of [
    [3, 3],
    [QR_SIZE - 4, 3],
    [3, QR_SIZE - 4],
  ]) {
    const hit = finder(cx, cy);
    if (hit !== null) return hit;
  }
  return (x * 7 + y * 13 + ((x * y) % 5) + ((x ^ y) % 3)) % 3 === 0;
}

export function FakeQr({ className }: { className?: string }) {
  const cells: React.ReactNode[] = [];
  for (let y = 0; y < QR_SIZE; y++)
    for (let x = 0; x < QR_SIZE; x++)
      if (isDark(x, y)) cells.push(<rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} />);
  return (
    <svg
      viewBox={`-1 -1 ${QR_SIZE + 2} ${QR_SIZE + 2}`}
      className={cn("rounded-md bg-white fill-black", className)}
      shapeRendering="crispEdges"
    >
      {cells}
    </svg>
  );
}
