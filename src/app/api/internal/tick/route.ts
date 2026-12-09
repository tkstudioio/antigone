import { createHash, timingSafeEqual } from "node:crypto";
import { apiError } from "@/lib/api-route";
import { cronSecret } from "@/lib/config";
import { runTick } from "@/lib/tick";

// Indexer reads for every open payment, the expiry pass, then webhook delivery and the keyless
// spends side by side, the spends within SPEND_BUDGET_MS (45 s) of the start (docs/lifecycle.md).
export const maxDuration = 60;

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Constant-time comparison of the bearer token with `CRON_SECRET`. */
function authorized(request: Request): boolean {
  const secret = cronSecret();
  const header = request.headers.get("authorization") ?? "";
  if (!secret || !header.startsWith("Bearer ")) return false;
  return timingSafeEqual(digest(header.slice("Bearer ".length)), digest(secret));
}

// GET /api/internal/tick — the periodic tick (vercel.json `schedules`, every 5 minutes). Public
// URL, so it requires `Authorization: Bearer ${CRON_SECRET}`. Answers with counts only.
export async function GET(request: Request) {
  if (!authorized(request)) return apiError(401, "Unauthorized");
  const report = await runTick(new Date());
  const spends: Record<string, number> = {};
  for (const { outcome } of report.spends) spends[outcome] = (spends[outcome] ?? 0) + 1;
  return Response.json({
    watched: report.watched,
    transitions: report.transitions.length,
    pending: report.pending.length,
    spends,
    webhooks: report.webhooks,
  });
}
