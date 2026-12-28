import Image from "next/image";

import { cn } from "@/lib/utils";

/** Real captures in `public/landing`: the iOS app from the simulator, the pay page from a browser. */
const screens = {
  "app-pay": { width: 780, height: 1695 },
  "app-pos-items": { width: 780, height: 1695 },
  "app-pos-qr": { width: 780, height: 1695 },
  "app-lightning": { width: 780, height: 1695 },
  "app-receipt": { width: 780, height: 1695 },
  "web-lightning": { width: 690, height: 1499 },
} as const;

type Props = {
  screen: keyof typeof screens;
  /** What the screen shows, for those who cannot see it. */
  alt: string;
  /** Load it first: only for what is visible without scrolling. */
  preload?: boolean;
  className?: string;
};

/** A real product screen in a plain phone outline. `className` sets its width. */
export function Screenshot({ screen, alt, preload, className }: Props) {
  return (
    <div
      className={cn(
        "w-64 shrink-0 overflow-hidden rounded-[2.25rem] border-4 border-foreground/80 bg-background shadow-[0_24px_60px_-24px_var(--chart-1)]",
        className
      )}
    >
      <Image
        src={`/landing/${screen}.webp`}
        alt={alt}
        {...screens[screen]}
        sizes="288px"
        preload={preload}
        className="h-auto w-full"
      />
    </div>
  );
}

/** Real captures of the dashboard, light theme (`docs/testing.md#captures`). */
export const windows = {
  "dashboard-payments": { width: 2560, height: 1600 },
  "dashboard-link": { width: 1024, height: 914 },
  "dashboard-refund": { width: 1024, height: 966 },
} as const;

type WindowProps = Omit<Props, "screen"> & { screen: keyof typeof windows };

/** A screen of the dashboard in a plain frame, as wide as its column or its `className`. */
export function WindowScreenshot({ screen, alt, preload, className }: WindowProps) {
  return (
    <div
      className={cn(
        "w-full overflow-hidden rounded-xl border-4 border-foreground/80 bg-background shadow-[0_24px_60px_-24px_var(--chart-1)]",
        className
      )}
    >
      <Image
        src={`/landing/${screen}.png`}
        alt={alt}
        {...windows[screen]}
        sizes="(min-width: 1024px) 560px, 100vw"
        preload={preload}
        className="h-auto w-full"
      />
    </div>
  );
}
