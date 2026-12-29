// The contract timing this app accepts, whatever the gateway publishes. NO server-only import: the
// server clamps its environment to these bounds and every browser refuses a contract outside them,
// so a gateway that lies consistently (in `GET /api/public/config` and in the contract) cannot sell
// a one-second dispute window.

/** Gateway-wide timing, whole seconds, as `GET /api/public/config` publishes it. */
export type GatewayTiming = {
  disputeWindowSec: number;
  arbitrationSec: number;
  renewalWindowSec: number;
  /** Time to pay after registering (`PAY_WINDOW_MINUTES`): an unpaid contract is that recent. */
  payWindowSec: number;
};

/** What the clocks of the parties, and of whoever dates a registration, may differ by. */
export const CLAIM_AT_TOLERANCE_SEC = 600;

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Inclusive bounds, seconds. The dispute and arbitration floors are what "protected" has to mean at
 * least; their ceilings keep a coin inside the renewals the contract tolerates. The renewal window
 * must leave the renewal job time (it flags a coin 12 h from expiry) and stay well inside a batch.
 */
export const TIMING_BOUNDS: Record<keyof GatewayTiming, { min: number; max: number }> = {
  disputeWindowSec: { min: DAY, max: 14 * DAY },
  arbitrationSec: { min: DAY, max: 14 * DAY },
  renewalWindowSec: { min: 12 * HOUR, max: 3 * DAY },
  payWindowSec: { min: 2 * MINUTE, max: HOUR },
};

/**
 * The end-to-end scripts and local testing shorten the windows: `NEXT_PUBLIC_ALLOW_TEST_TIMING=true`
 * lifts the bounds on the server and in the browser, but NEVER in a production build
 * (`NODE_ENV=production`, inlined by the bundler). Read per call; both names must stay literal.
 */
export function testTimingAllowed(): boolean {
  return (
    process.env.NODE_ENV !== "production" && process.env.NEXT_PUBLIC_ALLOW_TEST_TIMING === "true"
  );
}

/** The names of the given timing values outside their bounds (empty: fine, or test timing). */
export function timingViolations(timing: Partial<GatewayTiming>): (keyof GatewayTiming)[] {
  if (testTimingAllowed()) return [];
  return (Object.keys(timing) as (keyof GatewayTiming)[]).filter((name) => {
    const value = timing[name];
    const { min, max } = TIMING_BOUNDS[name];
    return !(typeof value === "number" && value >= min && value <= max);
  });
}

/** `value` moved inside its bounds (untouched under test timing). */
export function clampTiming(name: keyof GatewayTiming, value: number): number {
  if (testTimingAllowed()) return value;
  const { min, max } = TIMING_BOUNDS[name];
  return Math.min(max, Math.max(min, value));
}
