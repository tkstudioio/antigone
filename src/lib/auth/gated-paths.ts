/** The areas behind a session, as `src/proxy.ts` gates them (a test compares the two). */
export const GATED_PREFIXES = [
  "/dashboard",
  "/wallet",
  "/settings",
  "/api-keys",
  "/webhooks",
  "/payments",
  "/admin",
] as const;

export function isGatedPath(pathname: string): boolean {
  return GATED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
