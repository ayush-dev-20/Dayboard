import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import { uuidv7 } from "@/lib/ids";

const PROTECTED_PREFIXES = [
  "/today",
  "/inbox",
  "/tasks",
  "/notes",
  "/journal",
  "/canvases",
  "/projects",
  "/templates",
  "/automations",
  "/search",
  "/trash",
  "/settings",
  "/more",
  "/capture",
  "/review",
  "/admin",
  "/print",
  "/onboarding",
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The id of this request (V3 feature 13 §2): the one Caddy sent if it is a UUID, otherwise a new UUID v7. Anything else is
 * dropped, so a caller cannot put text of their choice into our logs or response headers.
 */
function requestIdFor(request: NextRequest): string {
  const given = request.headers.get("x-request-id");
  return given && UUID.test(given) ? given.toLowerCase() : uuidv7();
}

function isProtected(pathname: string): boolean {
  return PROTECTED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * Optimistic check only: no session cookie on a private page means "go sign in". It never decides
 * access. Real authorization is `requireUser()` in every page, action and route handler, because
 * a cookie can be present but expired or revoked.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  // API routes only get their request id here. Each one decides who may call it (`requireUser`, a secret, or nothing).
  if (pathname.startsWith("/api/")) {
    const requestId = requestIdFor(request);
    const apiHeaders = new Headers(request.headers);
    apiHeaders.set("x-request-id", requestId);
    const apiResponse = NextResponse.next({ request: { headers: apiHeaders } });
    apiResponse.headers.set("x-request-id", requestId);
    return apiResponse;
  }

  const path = `${pathname}${search}`;

  // The landing page is for visitors. Someone who (probably) has a session goes straight to Today;
  // a stale cookie just means Today sends them on to sign in, as for any private page.
  if (pathname === "/" && getSessionCookie(request)) {
    return NextResponse.redirect(new URL("/today", request.url));
  }

  if (isProtected(pathname) && !getSessionCookie(request)) {
    const url = new URL("/sign-in", request.url);
    url.searchParams.set("next", path);
    return NextResponse.redirect(url);
  }

  const requestId = requestIdFor(request);
  const headers = new Headers(request.headers);
  headers.set("x-request-id", requestId);
  headers.set("x-next-path", path);

  const response = NextResponse.next({ request: { headers } });
  response.headers.set("x-request-id", requestId);
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.[a-zA-Z0-9]+$).*)"],
};
