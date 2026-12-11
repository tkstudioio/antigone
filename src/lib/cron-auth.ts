import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";
import { cronSecret } from "@/lib/config";

const digest = (value: string) => createHash("sha256").update(value).digest();

/**
 * Whether a scheduled call (`vercel.json` `schedules`) carries `Authorization: Bearer
 * ${CRON_SECRET}`, compared in constant time. Always false while the secret is unset or short.
 */
export function isCronAuthorized(request: Request): boolean {
  const secret = cronSecret();
  const header = request.headers.get("authorization") ?? "";
  if (!secret || !header.startsWith("Bearer ")) return false;
  return timingSafeEqual(digest(header.slice("Bearer ".length)), digest(secret));
}
