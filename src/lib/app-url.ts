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
