import { OPERATOR_URL } from "@/lib/ark/operator";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function num(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return process.env[name] && Number.isFinite(value) && value > 0 ? value : fallback;
}

export const config = {
  network: "mutinynet" as const,
  // Read from NEXT_PUBLIC_ARK_OPERATOR_URL so the buyer's browser sees the same operator.
  operatorUrl: OPERATOR_URL,
  emulatorUrl: process.env.ARK_EMULATOR_URL || "https://emulator.mutinynet.arkade.sh",
  // Public base URL of the app (checkout links). No trailing slash.
  appUrl: (process.env.APP_URL || "http://localhost:3100").replace(/\/+$/, ""),
  checkoutTtlMs: num("CHECKOUT_TTL_MINUTES", 30) * MINUTE,
  disputeWindowMs: num("DISPUTE_WINDOW_DAYS", 7) * DAY,
  arbitrationMs: num("ARBITRATION_DAYS", 3) * DAY,
  renewWindowMs: num("RENEW_WINDOW_HOURS", 24) * HOUR,
};

/**
 * The bearer secret `GET /api/internal/tick` requires (the schedule sends
 * `Authorization: Bearer ${CRON_SECRET}`). Null when unset or shorter than 16 characters: the
 * tick then refuses every call. Read per call, not frozen at import.
 */
export function cronSecret(): string | null {
  const secret = process.env.CRON_SECRET ?? "";
  return secret.length >= 16 ? secret : null;
}

/**
 * The gateway-wide contract timing in whole seconds, as contracts carry it and as
 * `GET /api/public/config` publishes it for the buyer's browser to check `claimAt`, `arbitrateBy`
 * and `renewalWindow` against.
 */
export function gatewayTiming() {
  return {
    disputeWindowSec: Math.round(config.disputeWindowMs / 1000),
    arbitrationSec: Math.round(config.arbitrationMs / 1000),
    renewalWindowSec: Math.round(config.renewWindowMs / 1000),
  };
}
