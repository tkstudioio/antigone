import { apiError } from "@/lib/api-route";
import { isCronAuthorized } from "@/lib/cron-auth";
import { runPrune } from "@/lib/prune";

export const maxDuration = 60;

// GET /api/internal/prune — the periodic prune (vercel.json `schedules`, hourly): ended request
// budgets, expired login challenges and old signed requests that are no evidence (docs/data.md).
// Public URL, so it requires `Authorization: Bearer ${CRON_SECRET}`. Answers with counts only.
export async function GET(request: Request) {
  if (!isCronAuthorized(request)) return apiError(401, "Unauthorized");
  return Response.json(await runPrune(new Date()));
}
