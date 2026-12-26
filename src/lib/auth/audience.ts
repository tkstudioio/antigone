import { appUrl, GatewayNotConfiguredError } from "@/lib/app-url";
import { previousOrigins } from "@/lib/auth/previous-origins";

/**
 * The audience of signed requests: the origin (`scheme://host[:port]`) of the gateway a request is
 * meant for, part of the signed envelope. Isomorphic.
 *
 * - In a browser: the page's own origin, the one the request is sent to. Never a value the server
 *   reports: a preview or a look-alike site only ever obtains signatures for its own origin.
 * - On the server: the origin of `APP_URL`, never the request's `Host` header. Throws
 *   {@link GatewayNotConfiguredError} when it is unset in production or not an http(s) URL.
 */
export function currentAudience(): string {
  if (typeof window !== "undefined") return window.location.origin;
  let url: URL;
  try {
    url = new URL(appUrl());
  } catch (error) {
    if (error instanceof GatewayNotConfiguredError) throw error;
    throw new GatewayNotConfiguredError("APP_URL is not a valid URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new GatewayNotConfiguredError("APP_URL is not an http(s) URL");
  }
  return url.origin;
}

/**
 * The audiences STORED evidence may have been signed for: this gateway's origin and the ones it had
 * before (`previousOrigins`). Never for incoming requests or logins: those use `currentAudience`.
 */
export function evidenceAudiences(): string[] {
  return [currentAudience(), ...previousOrigins()];
}
