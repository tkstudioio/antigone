import type { NextRequest } from "next/server";
import { apiError } from "@/lib/api-route";
import { requireSessionRoute } from "@/lib/auth/session";
import { consumeRateLimit } from "@/lib/auth/rate-limit";
import { SIGNER_PUBKEY_HEADER, signedRoute } from "@/lib/auth/signed-route";
import {
  MerchantNotReadyError,
  MerchantSuspendedError,
  PaymentAmountTooSmallError,
  TooManyOpenPaymentsError,
  createMerchantPayment,
} from "@/lib/backend/mutations-payments";
import { listMerchantPayments } from "@/lib/backend/query-payments";
import { GatewayNotConfiguredError } from "@/lib/backend/query-settings";
import { config } from "@/lib/config";
import { FIAT_PRICING_ENABLED } from "@/lib/fiat-pricing";
import {
  PRICING_UNAVAILABLE,
  merchantCreatePaymentSchema,
  merchantPaymentsQuerySchema,
} from "@/validators/payments";

/** Per merchant, not per IP: a script cannot flood the table with open links. */
const withinBudget = (pubkey: string) =>
  consumeRateLimit(`create-payment:${pubkey}`, config.dashboardPaymentsPerMinute, 60_000);
const tooMany = () => apiError(429, "Too many payments created. Try again shortly.");

// GET /api/merchant/payments?page=N&status=S&search=Q — the session merchant's payments, newest
// first. `status` is one payment status or `all`; `search` matches part of the id or the whole reference.
export async function GET(request: Request) {
  const auth = await requireSessionRoute();
  if (!auth.ok) return auth.response;
  const parsed = merchantPaymentsQuerySchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams)
  );
  if (!parsed.success) return apiError(422, "Invalid query");
  const result = await listMerchantPayments(auth.session.user.pubkey, parsed.data);
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}

// POST /api/merchant/payments — create a payment from the dashboard or the mobile POS (signer
// `merchant`): the API's fields without metadata, return URLs optional. Answers the same PaymentDto
// as /api/v1.
//
// The merchant's budget is checked as soon as the merchant is known for certain: for a session
// before the signed action is stored; for the app, whose header only claims a key, once the
// signature proved it (before that `signedRoute` limits the caller's IP), so nobody can spend
// another merchant's budget.
export async function POST(req: NextRequest, ctx: { params: Promise<Record<string, string>> }) {
  if (!req.headers.has(SIGNER_PUBKEY_HEADER)) {
    const auth = await requireSessionRoute();
    if (!auth.ok) return auth.response;
    if (!(await withinBudget(auth.session.user.pubkey))) return tooMany();
  }
  return createSigned(req, ctx);
}

const createSigned = signedRoute({
  schema: merchantCreatePaymentSchema,
  signer: "merchant",
  handler: async ({ session, pubkey, payload }) => {
    if (!session && !(await withinBudget(pubkey))) return tooMany();
    if (payload.price && !FIAT_PRICING_ENABLED) return apiError(422, PRICING_UNAVAILABLE);
    try {
      const { payment } = await createMerchantPayment(pubkey, payload);
      return Response.json(payment, { status: 201 });
    } catch (error) {
      if (error instanceof MerchantSuspendedError) return apiError(403, error.message);
      if (error instanceof MerchantNotReadyError) return apiError(403, error.message);
      if (error instanceof TooManyOpenPaymentsError) return apiError(429, error.message);
      if (error instanceof PaymentAmountTooSmallError) {
        return apiError(422, error.message, { minimum: error.minimum });
      }
      if (error instanceof GatewayNotConfiguredError) return apiError(503, error.message);
      throw error;
    }
  },
});
