import { Muted } from "@tkstudio/design-system";

/** "Waiting for the deposit…" with what the user may do meanwhile. */
export function ReceiveWaiting({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1 text-center">
      <p className="flex items-center gap-2 text-sm">
        <span
          aria-hidden
          className="size-2 rounded-full bg-primary-text motion-safe:animate-pulse"
        />
        Waiting for the deposit…
      </p>
      <Muted className="text-xs text-pretty">{children}</Muted>
    </div>
  );
}
