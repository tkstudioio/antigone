import { OPERATOR_URL } from "@/lib/ark/operator";
import { clampTiming, type GatewayTiming } from "@/lib/contract/timing";
import { clampLinkTtlMinutes } from "@/lib/payment-link";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function num(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return process.env[name] && Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * A contract timing setting in milliseconds, kept inside the bounds every browser enforces
 * (`TIMING_BOUNDS`): outside them no buyer could pay, so the nearest bound is used, loudly.
 */
function timingMs(name: string, fallback: number, unitMs: number, key: keyof GatewayTiming) {
  const wanted = (num(name, fallback) * unitMs) / 1000;
  const seconds = clampTiming(key, wanted);
  if (seconds !== wanted) {
    console.error(`[config] ${name} is outside the accepted bounds: using ${seconds} seconds`);
  }
  return seconds * 1000;
}

/** `POST /api/v1/payments` calls per minute and merchant (`API_PAYMENTS_PER_MINUTE`). */
export const DEFAULT_API_PAYMENTS_PER_MINUTE = 60;
/** Dashboard and app payment creations per minute and merchant (`DASHBOARD_PAYMENTS_PER_MINUTE`). */
export const DEFAULT_DASHBOARD_PAYMENTS_PER_MINUTE = 30;
/** Payment links (`created` payments) a merchant may have open at once (`MAX_OPEN_PAYMENTS`). */
export const DEFAULT_MAX_OPEN_PAYMENTS = 1000;

export const config = {
  network: "mutinynet" as const,
  // Read from NEXT_PUBLIC_ARK_OPERATOR_URL so the buyer's browser sees the same operator.
  operatorUrl: OPERATOR_URL,
  emulatorUrl: process.env.ARK_EMULATOR_URL || "https://emulator.mutinynet.arkade.sh",
  // Default lifetime of a payment link, until the customer clicks "Pay now" (the env name is kept).
  // A payment, or the merchant's settings, may choose another one.
  // Clamped to the bounds a request may ask for, so the dashboard can always send it back.
  defaultLinkTtlMs: clampLinkTtlMinutes(num("CHECKOUT_TTL_MINUTES", 30)) * MINUTE,
  // Time to pay once the customer clicked "Pay now" (the buyer registered).
  payWindowMs: timingMs("PAY_WINDOW_MINUTES", 10, MINUTE, "payWindowSec"),
  disputeWindowMs: timingMs("DISPUTE_WINDOW_DAYS", 7, DAY, "disputeWindowSec"),
  arbitrationMs: timingMs("ARBITRATION_DAYS", 3, DAY, "arbitrationSec"),
  renewWindowMs: timingMs("RENEW_WINDOW_HOURS", 24, HOUR, "renewalWindowSec"),
  // Limits on payment creation, per merchant (429 beyond them).
  apiPaymentsPerMinute: num("API_PAYMENTS_PER_MINUTE", DEFAULT_API_PAYMENTS_PER_MINUTE),
  dashboardPaymentsPerMinute: num(
    "DASHBOARD_PAYMENTS_PER_MINUTE",
    DEFAULT_DASHBOARD_PAYMENTS_PER_MINUTE
  ),
  maxOpenPayments: num("MAX_OPEN_PAYMENTS", DEFAULT_MAX_OPEN_PAYMENTS),
};

/**
 * The gateway cannot take payments yet: the admin has not signed a fee address (or it is invalid),
 * or the deployment misses a setting it needs (`APP_URL`). Routes answer 503.
 */
export class GatewayNotConfiguredError extends Error {
  constructor(reason: string) {
    super(`Gateway not configured: ${reason}`);
    this.name = "GatewayNotConfiguredError";
  }
}

/**
 * Public base URL of the app (checkout links), no trailing slash. Read per call. In production an
 * unset `APP_URL` throws {@link GatewayNotConfiguredError} instead of handing out localhost links;
 * elsewhere it defaults to the dev server, `http://localhost:3000`.
 */
export function appUrl(): string {
  const url = (process.env.APP_URL ?? "").replace(/\/+$/, "");
  if (url) return url;
  if (process.env.NODE_ENV === "production")
    throw new GatewayNotConfiguredError("APP_URL is not set");
  return "http://localhost:3000";
}

/**
 * The bearer secret `GET /api/internal/tick` requires (the schedule sends
 * `Authorization: Bearer ${CRON_SECRET}`). Null when unset or shorter than 16 characters: the
 * tick then refuses every call. Read per call, not frozen at import.
 */
export function cronSecret(): string | null {
  const secret = process.env.CRON_SECRET ?? "";
  return secret.length >= 16 ? secret : null;
}

const NEXTAUTH_SECRET_MIN_LENGTH = 32;

/**
 * The secret NextAuth signs session tokens with: whoever guesses it forges any session, the admin's
 * included. A value shorter than 32 characters throws in production (`src/instrumentation.ts` calls
 * this at server start) and is null elsewhere. The value is never part of the error.
 */
export function nextAuthSecret(): string | null {
  const secret = process.env.NEXTAUTH_SECRET ?? "";
  if (secret.length >= NEXTAUTH_SECRET_MIN_LENGTH) return secret;
  if (process.env.NODE_ENV === "production")
    throw new GatewayNotConfiguredError(
      `NEXTAUTH_SECRET must be at least ${NEXTAUTH_SECRET_MIN_LENGTH} characters`
    );
  return null;
}

/**
 * The gateway-wide contract timing in whole seconds, as contracts carry it and as
 * `GET /api/public/config` publishes it for the buyer's browser to check `claimAt`, `arbitrateBy`
 * and `renewalWindow` against.
 */
export function gatewayTiming(): GatewayTiming {
  return {
    disputeWindowSec: Math.round(config.disputeWindowMs / 1000),
    arbitrationSec: Math.round(config.arbitrationMs / 1000),
    renewalWindowSec: Math.round(config.renewWindowMs / 1000),
    // Time to pay after registering, so it also bounds how long before now an unpaid contract can
    // have been registered: the pay page checks it before showing a QR to a browser with no
    // checkout record.
    payWindowSec: Math.round(config.payWindowMs / 1000),
  };
}
