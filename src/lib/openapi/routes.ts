// The inventory of every HTTP route under `src/app/api`, classified by who calls it. It feeds the
// route table of the docs (`/docs/reference/routes`) and is checked against the route files on disk
// by `pnpm docs:openapi --check` and `src/lib/openapi/document.test.ts`: a route added, removed or
// given another method without updating this list fails the check.

export type RouteAudience =
  /** `/api/v1`: the merchant's server, with an API key. */
  | "integrator"
  /** Public reads anyone may call (the hosted pages call them too). */
  | "public"
  /** Called by the hosted pay page, signed in the buyer's browser. */
  | "hosted-checkout"
  /** Called by the gateway's merchant dashboard (session, signed in the merchant's browser). */
  | "merchant-dashboard"
  /** Called by the gateway's admin area. */
  | "admin"
  /** Passwordless login and registration. */
  | "auth"
  /** The E2E encrypted dispute chat (merchant, buyer, arbiter). */
  | "chat"
  /** Scheduled jobs (`CRON_SECRET`). */
  | "cron"
  /** The integration docs at `/docs`. */
  | "docs";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type RouteEntry = {
  /** URL path, `{param}` style. */
  path: string;
  method: HttpMethod;
  audience: RouteAudience;
  auth: string;
  summary: string;
  /** Documented in the OpenAPI document (`public/openapi.json`). */
  openapi?: true;
};

export const ROUTES: readonly RouteEntry[] = [
  // Integrator API
  {
    path: "/api/v1/payments",
    method: "POST",
    audience: "integrator",
    auth: "API key (Bearer sk_…)",
    summary: "Create a payment and get its checkout URL",
    openapi: true,
  },
  {
    path: "/api/v1/payments/{id}",
    method: "GET",
    audience: "integrator",
    auth: "API key (Bearer sk_…)",
    summary: "Read one of your payments",
    openapi: true,
  },
  // Public reads
  {
    path: "/api/pay/{id}",
    method: "GET",
    audience: "public",
    auth: "the link's token (without it a limited view)",
    summary: "Checkout view of a payment (what the hosted page shows and verifies)",
    openapi: true,
  },
  {
    path: "/api/pay/{id}/sync",
    method: "GET",
    audience: "public",
    auth: "none (30/min per IP)",
    summary: "Read the payment's coins from the indexer now; answers the status",
    openapi: true,
  },
  {
    path: "/api/pay/{id}/sync",
    method: "POST",
    audience: "public",
    auth: "none (30/min per IP)",
    summary: "Same as GET (unsigned POST allowed)",
    openapi: true,
  },
  {
    path: "/api/public/config",
    method: "GET",
    audience: "public",
    auth: "none",
    summary: "Arbiter key, signed fee settings, network and contract timing",
    openapi: true,
  },
  // Hosted checkout and receipt (buyer's browser)
  {
    path: "/api/public/rates",
    method: "GET",
    audience: "hosted-checkout",
    auth: "none (120/min per IP)",
    summary: "Signed exchange rate quotes, which the browser verifies",
  },
  {
    path: "/api/pay/{id}/contract",
    method: "POST",
    audience: "hosted-checkout",
    auth: "signed: body-pubkey (fresh buyer key) + the link's token",
    summary: "Register the buyer key and refund address; freezes the contract",
  },
  {
    path: "/api/pay/{id}/release",
    method: "POST",
    audience: "hosted-checkout",
    auth: "signed: payment-buyer",
    summary:
      "Legacy: store the buyer's pre-signed release for the merchant to co-sign (409 on current payments)",
  },
  {
    path: "/api/pay/{id}/dispute",
    method: "POST",
    audience: "hosted-checkout",
    auth: "signed: payment-buyer",
    summary: "Store the buyer's dispute reason (after the on-chain dispute)",
  },
  {
    path: "/api/pay/{id}/refund-offer",
    method: "GET",
    audience: "hosted-checkout",
    auth: "the link's token",
    summary: "The merchant's signed partial refund offer, for the buyer to verify and co-sign",
  },
  {
    path: "/api/pay/{id}/refund-offer/read",
    method: "POST",
    audience: "hosted-checkout",
    auth: "signed: payment-buyer",
    summary: "The same offer, for the buyer without the link",
  },
  {
    path: "/api/pay/{id}/read",
    method: "POST",
    audience: "hosted-checkout",
    auth: "signed: payment-buyer",
    summary: "The full checkout view, for the buyer without the link",
  },
  // Merchant dashboard
  {
    path: "/api/merchant/settings",
    method: "GET",
    audience: "merchant-dashboard",
    auth: "session",
    summary: "Settings plus the signed records the browser re-verifies",
  },
  {
    path: "/api/merchant/settings",
    method: "PUT",
    audience: "merchant-dashboard",
    auth: "signed: session",
    summary: "Save display name and payout address",
  },
  {
    path: "/api/merchant/webhook",
    method: "PUT",
    audience: "merchant-dashboard",
    auth: "signed: session",
    summary: "Save or clear the webhook URL",
  },
  {
    path: "/api/merchant/checkout-settings",
    method: "PUT",
    audience: "merchant-dashboard",
    auth: "signed: session",
    summary: "Save the default payment link lifetime and return URLs",
  },
  {
    path: "/api/merchant/webhook-secret/reveal",
    method: "POST",
    audience: "merchant-dashboard",
    auth: "signed: session (10/min per IP)",
    summary: "Reveal the webhook signing secret",
  },
  {
    path: "/api/merchant/webhook-secret",
    method: "POST",
    audience: "merchant-dashboard",
    auth: "signed: session",
    summary: "Rotate the webhook signing secret",
  },
  {
    path: "/api/merchant/webhook-deliveries",
    method: "GET",
    audience: "merchant-dashboard",
    auth: "session",
    summary: "Webhook events and their delivery attempts",
  },
  {
    path: "/api/merchant/api-keys",
    method: "GET",
    audience: "merchant-dashboard",
    auth: "session",
    summary: "List API keys (never the secret or hash)",
  },
  {
    path: "/api/merchant/api-keys",
    method: "POST",
    audience: "merchant-dashboard",
    auth: "signed: session",
    summary: "Create an API key (secret returned once)",
  },
  {
    path: "/api/merchant/api-keys/{id}/revoke",
    method: "POST",
    audience: "merchant-dashboard",
    auth: "signed: session",
    summary: "Revoke an API key",
  },
  {
    path: "/api/merchant/payments",
    method: "GET",
    audience: "merchant-dashboard",
    auth: "session",
    summary: "Paged payment list (page, status, search)",
  },
  {
    path: "/api/merchant/payments",
    method: "POST",
    audience: "merchant-dashboard",
    auth: "signed: session",
    summary: "Create a payment from the dashboard (return URLs optional)",
  },
  {
    path: "/api/merchant/wallet/payments",
    method: "GET",
    audience: "merchant-dashboard",
    auth: "session",
    summary: "Which of the given transaction ids belong to one of your payments (wallet labels)",
  },
  {
    path: "/api/merchant/payments/{id}/cancel",
    method: "POST",
    audience: "merchant-dashboard",
    auth: "signed: session",
    summary: "Cancel a payment link nobody opened (created → expired)",
  },
  {
    path: "/api/merchant/payments/{id}",
    method: "GET",
    audience: "merchant-dashboard",
    auth: "session",
    summary: "Payment detail plus the evidence the merchant's browser verifies",
  },
  {
    path: "/api/merchant/payments/{id}/refund-offer",
    method: "POST",
    audience: "merchant-dashboard",
    auth: "signed: merchant (session or x-request-pubkey)",
    summary: "Store the merchant's pre-signed partial refund offer",
  },
  {
    path: "/api/merchant/payments/read",
    method: "POST",
    audience: "merchant-dashboard",
    auth: "signed: merchant (session or x-request-pubkey)",
    summary: "Signed read of the paged payment list (body: page, status, search); used by the app",
  },
  {
    path: "/api/merchant/payments/{id}/read",
    method: "POST",
    audience: "merchant-dashboard",
    auth: "signed: merchant (session or x-request-pubkey)",
    summary: "Signed read of one payment with its evidence (empty body); used by the app",
  },
  // Admin
  {
    path: "/api/admin/settings",
    method: "GET",
    audience: "admin",
    auth: "admin session",
    summary: "Fee settings and the signed fee action",
  },
  {
    path: "/api/admin/settings",
    method: "PUT",
    audience: "admin",
    auth: "signed: admin",
    summary: "Save fee (basis points) and fee address",
  },
  {
    path: "/api/admin/merchants",
    method: "GET",
    audience: "admin",
    auth: "admin session",
    summary: "Paged merchant list",
  },
  {
    path: "/api/admin/merchants/{pubkey}/suspend",
    method: "POST",
    audience: "admin",
    auth: "signed: admin",
    summary: "Suspend or restore a merchant",
  },
  {
    path: "/api/admin/disputes",
    method: "GET",
    audience: "admin",
    auth: "admin session",
    summary: "Disputed and swept payments by arbitration deadline",
  },
  {
    path: "/api/admin/disputes/{id}",
    method: "GET",
    audience: "admin",
    auth: "admin session",
    summary: "One dispute: stored contract, coin, reason, verdict",
  },
  {
    path: "/api/admin/disputes/{id}/verdict",
    method: "POST",
    audience: "admin",
    auth: "signed: admin",
    summary: "Record the arbiter's signed verdict (after the on-chain arbitrate)",
  },
  // Auth
  {
    path: "/api/auth/challenge",
    method: "POST",
    audience: "auth",
    auth: "none (10/min per IP)",
    summary: "Issue a single-use login challenge",
  },
  {
    path: "/api/auth/register",
    method: "POST",
    audience: "auth",
    auth: "signed: body-pubkey (5/min per IP)",
    summary: "Register (or re-register) an account pubkey and username",
  },
  {
    path: "/api/auth/{...nextauth}",
    method: "GET",
    audience: "auth",
    auth: "NextAuth",
    summary: "NextAuth session, CSRF and sign-out endpoints",
  },
  {
    path: "/api/auth/{...nextauth}",
    method: "POST",
    audience: "auth",
    auth: "NextAuth (signed challenge)",
    summary: "NextAuth credentials sign-in with the signed challenge",
  },
  // Dispute chat
  {
    path: "/api/chat/{id}/messages",
    method: "POST",
    audience: "chat",
    auth: "signed: chat-party (20/min per IP)",
    summary: "Post one E2E encrypted dispute-chat message (envelope v2)",
  },
  {
    path: "/api/chat/{id}/read",
    method: "POST",
    audience: "chat",
    auth: "signed: chat-party (60/min per IP)",
    summary: "Read one page of the dispute chat's ciphertext after a message id",
  },
  // Cron
  {
    path: "/api/internal/tick",
    method: "GET",
    audience: "cron",
    auth: "Bearer CRON_SECRET",
    summary: "Sync payments, expire checkouts, deliver webhooks, submit claim/bounce/fallback",
  },
  {
    path: "/api/internal/renew",
    method: "GET",
    audience: "cron",
    auth: "Bearer CRON_SECRET",
    summary: "Sync payments and renew contract coins near batch expiry",
  },
  {
    path: "/api/internal/prune",
    method: "GET",
    audience: "cron",
    auth: "Bearer CRON_SECRET",
    summary: "Delete ended rate limits, expired challenges and old signed requests (not evidence)",
  },
  // Docs
  {
    path: "/api/docs/search",
    method: "GET",
    audience: "docs",
    auth: "none",
    summary: "Full-text search of these docs",
  },
];
