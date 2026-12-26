import { apiError } from "@/lib/api-route";
import { isCronAuthorized } from "@/lib/cron-auth";
import { runTick } from "@/lib/tick";

// Indexer reads for a page of the open payments (time-boxed), then the expiry pass, webhook delivery and the
// keyless Arkade transactions side by side, each within its budget from the start
// (docs/lifecycle.md). Renewals have their own route (/api/internal/renew).
export const maxDuration = 60;

// GET /api/internal/tick — the periodic tick (vercel.json `schedules`, every 15 minutes). Public
// URL, so it requires `Authorization: Bearer ${CRON_SECRET}`. Answers with counts only.
export async function GET(request: Request) {
  if (!isCronAuthorized(request)) return apiError(401, "Unauthorized");
  const report = await runTick(new Date());
  const spends: Record<string, number> = {};
  for (const { outcome } of report.spends) spends[outcome] = (spends[outcome] ?? 0) + 1;
  return Response.json({
    watched: report.watched,
    covered: report.covered,
    deferred: report.deferred,
    transitions: report.transitions.length,
    pending: report.pending.length,
    spends,
    unreadable: report.unreadable,
    webhooks: report.webhooks,
  });
}
