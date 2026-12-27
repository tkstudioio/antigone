import { apiError } from "@/lib/api-route";
import { isCronAuthorized } from "@/lib/cron-auth";
import { runRenewals } from "@/lib/renew";

// A sync, then renewals, a few at a time, each waiting for a batch (14–61 s on mutinynet): none is
// started past RENEW_BUDGET_MS (240 s), leaving the rest for a renewal already forfeiting, which
// the SDK finishes whatever the deadline (docs/lifecycle.md, R-P2-31).
export const maxDuration = 300;

// GET /api/internal/renew — the periodic renewal job (vercel.json `schedules`, every 15 minutes).
// Public URL, so it requires `Authorization: Bearer ${CRON_SECRET}`. Answers with counts only.
export async function GET(request: Request) {
  if (!isCronAuthorized(request)) return apiError(401, "Unauthorized");
  const report = await runRenewals(new Date());
  const renewals: Record<string, number> = {};
  for (const { outcome } of report.renewals) renewals[outcome] = (renewals[outcome] ?? 0) + 1;
  return Response.json({
    watched: report.watched,
    covered: report.covered,
    deferred: report.deferred,
    transitions: report.transitions.length,
    renewals,
  });
}
