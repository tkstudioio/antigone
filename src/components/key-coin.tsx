import { Logo } from "@/components/logo";
import { cn } from "@/lib/utils";
import type { CreateStage } from "@/stores/create-stage";

const CENTER = 200;
const WORDS = 12;
const BEAD_RADIUS = 138;

/** Rounded, so that the server and the browser print the same markup. */
function polar(radius: number, degrees: number): [string, string] {
  const angle = ((degrees - 90) * Math.PI) / 180;
  return [
    (CENTER + radius * Math.cos(angle)).toFixed(2),
    (CENTER + radius * Math.sin(angle)).toFixed(2),
  ];
}

/** One line that never lifts: a Greek key border bent around the coin, from 12 o'clock. */
const MEANDER = (() => {
  const units = 32;
  const inner = 157;
  const cell = 8;
  const step = 360 / units / 4;
  // One unit on a 4 × 3 grid: [along the ring, outwards].
  const unit = [
    [0, 0],
    [0, 3],
    [1, 3],
    [2, 3],
    [3, 3],
    [3, 1],
    [2, 1],
    [2, 2],
    [1, 2],
    [1, 0],
    [2, 0],
    [3, 0],
  ];
  const points = Array.from({ length: units }, (_, n) =>
    unit.map(([u, v]) => polar(inner + v * cell, (n * 4 + u) * step).join(" "))
  ).flat();
  return `M${points.join("L")}Z`;
})();

const BEADS = Array.from({ length: WORDS }, (_, i) => polar(BEAD_RADIUS, (i * 360) / WORDS));

/**
 * The coin struck while an account is created: each finished step engraves a quarter of the Greek
 * key border and fills the medallion a little more; the 12 beads are the 12 words. Decorative
 * (the stepper carries the progress for assistive tech), CSS transitions only, still under
 * `prefers-reduced-motion`.
 */
export function KeyCoin({ stage, className }: { stage: CreateStage; className?: string }) {
  const progress = (stage - 1) / 4;
  const complete = stage === 5;

  return (
    <div
      aria-hidden
      data-slot="key-coin"
      style={{ "--coin-progress": progress } as React.CSSProperties}
      className={cn("relative isolate aspect-square", className)}
    >
      <span
        className={cn(
          "absolute -inset-1/4 -z-10 rounded-full bg-glow-primary blur-3xl transition-opacity duration-1000 motion-reduce:transition-none",
          "opacity-[calc(0.35+var(--coin-progress)*0.65)] starting:opacity-0"
        )}
      />

      <svg viewBox="0 0 400 400" fill="none" className="absolute inset-0 size-full">
        <g className="stroke-border" strokeWidth={1.5}>
          <circle cx={CENTER} cy={CENTER} r={194} />
          <circle cx={CENTER} cy={CENTER} r={149} />
          <path d={MEANDER} strokeWidth={2} />
        </g>
        <path
          d={MEANDER}
          pathLength={1}
          strokeWidth={2.5}
          className={cn(
            "stroke-primary-text transition-[stroke-dashoffset] duration-[1400ms] ease-in-out [stroke-dasharray:1] motion-reduce:transition-none",
            "[stroke-dashoffset:calc(1-var(--coin-progress))] starting:[stroke-dashoffset:1]",
            stage === 1 && "invisible"
          )}
        />
        <circle
          cx={CENTER}
          cy={CENTER}
          r={194}
          strokeWidth={2.5}
          className={cn(
            "stroke-primary-text transition-opacity delay-700 duration-700 motion-reduce:transition-none",
            complete ? "opacity-100 starting:opacity-0" : "opacity-0"
          )}
        />
        {BEADS.map(([cx, cy], i) => (
          <circle
            key={i}
            cx={cx}
            cy={cy}
            r={3.5}
            style={{ transitionDelay: `${i * 60}ms` }}
            className={cn(
              "transition-colors duration-500 motion-reduce:transition-none",
              stage >= 2 ? "fill-primary-text starting:fill-border" : "fill-border"
            )}
          />
        ))}
      </svg>

      {/* The medallion: its outline is always there, the solid one rises over it. */}
      <div className="absolute inset-[22%] overflow-hidden rounded-full">
        <Logo
          variant="mark"
          className="absolute inset-0 size-full text-muted-foreground/50 [&_path]:fill-none [&_path]:stroke-current [&_path]:stroke-[0.6]"
        />
        <Logo
          variant="mark"
          className={cn(
            "absolute inset-0 size-full transition-[clip-path] duration-[1400ms] ease-in-out motion-reduce:transition-none",
            "[clip-path:inset(calc((1-var(--coin-progress))*100%)_0_0_0)] starting:[clip-path:inset(100%_0_0_0)]"
          )}
        />
        {complete && (
          <span className="absolute inset-y-0 -left-full w-1/2 -skew-x-12 bg-linear-to-r from-transparent via-background/50 to-transparent transition-[left] delay-[1300ms] duration-700 ease-out motion-safe:left-[150%] motion-reduce:hidden starting:-left-full" />
        )}
      </div>
    </div>
  );
}
