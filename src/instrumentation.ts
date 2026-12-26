import { nextAuthSecret } from "@/lib/config";

/**
 * Runs once when a server instance starts (Next skips it during `next build`). Settings the app must
 * not serve without are checked here: a throw makes every request of the instance fail.
 */
export function register() {
  nextAuthSecret();
}
