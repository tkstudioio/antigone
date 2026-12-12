import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";
import { NONCE_HEADER, SIGNATURE_HEADER, TIMESTAMP_HEADER } from "@/lib/auth/signed-envelope";

// Two gates, both cheap and fail-closed:
//  1. Pages: merchant pages need any session, `/admin` needs an admin session; otherwise redirect
//     to `/login`. Everything else (`/`, `/login`, `/create`, `/restore`, `/pay/*`, `/receipt/*`)
//     is public.
//  2. API: any data-mutating request on /api/* must carry the three signature headers, otherwise it
//     is rejected before the route runs. This does NOT read bodies nor verify signatures: full
//     verification lives in `signedRoute` (src/lib/auth/signed-route.ts), which has the session and
//     returns the typed payload. API routes do their own auth.

const MERCHANT_PREFIXES = [
  "/dashboard",
  "/wallet",
  "/settings",
  "/api-keys",
  "/webhooks",
  "/payments",
];
const ADMIN_PREFIX = "/admin";

function under(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Endpoints that are legitimately unsigned: login challenge–response, NextAuth internals and the
 * API-key-authenticated public API.
 */
const UNSIGNED_EXACT_PATHS = new Set([
  "/api/auth/challenge",
  "/api/auth/signout",
  "/api/auth/_log",
  "/api/auth/csrf",
  "/api/auth/session",
]);
const UNSIGNED_PATH_PREFIXES = [
  "/api/auth/callback/",
  // Public merchant API (Phase 2): server-to-server calls authenticated by a Bearer API key
  // (`authenticateApiKey`), not by a browser signature. Each route does its own auth.
  "/api/v1/",
];

/**
 * Public, input-free and rate-limited: `POST /api/pay/<id>/sync` asks the server to read a
 * payment's coins from the indexer now (the route does its own per-IP limit).
 */
const UNSIGNED_PATTERNS = [/^\/api\/pay\/[^/]+\/sync$/];

function isUnsignedAllowed(pathname: string): boolean {
  return (
    UNSIGNED_EXACT_PATHS.has(pathname) ||
    UNSIGNED_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix)) ||
    UNSIGNED_PATTERNS.some((pattern) => pattern.test(pathname))
  );
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith("/api/")) {
    if (!MUTATING_METHODS.has(request.method.toUpperCase())) return NextResponse.next();
    if (isUnsignedAllowed(pathname)) return NextResponse.next();

    const { headers } = request;
    if (
      !headers.get(SIGNATURE_HEADER) ||
      !headers.get(TIMESTAMP_HEADER) ||
      !headers.get(NONCE_HEADER)
    ) {
      return NextResponse.json({ error: "Missing signature" }, { status: 401 });
    }
    return NextResponse.next();
  }

  const needsAdmin = under(pathname, ADMIN_PREFIX);
  const needsSession = needsAdmin || MERCHANT_PREFIXES.some((p) => under(pathname, p));
  if (!needsSession) return NextResponse.next();

  const token = await getToken({ req: request, secret: process.env.NEXTAUTH_SECRET });
  if (!token || (needsAdmin && token.isAdmin !== true)) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  // The admin is not a merchant: merchant pages send them to the admin area.
  if (!needsAdmin && token.isAdmin === true) {
    return NextResponse.redirect(new URL("/admin/disputes", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    "/api/:path*",
    "/dashboard/:path*",
    "/wallet/:path*",
    "/settings/:path*",
    "/api-keys/:path*",
    "/webhooks/:path*",
    "/payments/:path*",
    "/admin/:path*",
  ],
};
