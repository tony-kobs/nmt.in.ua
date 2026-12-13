import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { isKnownPage, normalizePagePath } from "@/constants/appRoutes";
import { PUBLIC_PAGE_PATHS } from "@/constants/publicRoutes";
import { contentSecurityPolicy, createRequestNonce } from "@/lib/contentSecurityPolicy";
import { hasPermission } from "@/modules/auth/permissions";
import { isMarathonManagePath, isPublicMarathonPath } from "@/modules/marathons/daily/routes";
import { logRateLimit, budgetKeyType } from "@/lib/rateLimit";
import { rateLimitHtml, rateLimitJson } from "@/lib/rateLimitResponse";
import {
  BUDGET_WINDOW_MS,
  budgetCharges,
  isPublicAsset,
  isServerActionRequest,
  isUncountedRequest,
  takeCharges,
  type BudgetBucket,
} from "@/lib/requestBudget";
import { clientIp, isBlockedPath } from "@/lib/security";
import { absoluteSiteUrl } from "@/lib/siteOrigin";
import { parentMustLeave } from "@/modules/parent-students/parentCabinet";
import { isPlatformStaff, type SessionPayload } from "@/modules/auth/types";
import {
  SESSION_COOKIE_NAME,
  verifySessionToken,
} from "@/modules/auth/sessionToken";
import {
  ATTRIBUTION_MAX_AGE_SEC,
  PROMO_COOKIE,
  REF_COOKIE,
  attributionFromSearch,
} from "@/modules/promo/values";

function redirectOnSite(path: string): NextResponse {
  return NextResponse.redirect(absoluteSiteUrl(path));
}

const buckets = new Map<string, BudgetBucket>();

function isPublicPath(pathname: string): boolean {
  if (isPublicAsset(pathname)) return true;
  // Includes `/t` so public teacher cards (`/t/{slug}`) skip the auth guard.
  return PUBLIC_PAGE_PATHS.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  ) || isPublicMarathonPath(pathname);
}

function requiresAdmin(pathname: string): boolean {
  return (
    pathname === "/settings" ||
    pathname.startsWith("/settings/") ||
    pathname === "/admin/textbook" ||
    pathname.startsWith("/admin/textbook/") ||
    pathname === "/profiles" ||
    pathname.startsWith("/profiles/") ||
    pathname === "/feedback" ||
    pathname.startsWith("/feedback/") ||
    pathname === "/tasks" ||
    pathname.startsWith("/tasks/") ||
    pathname === "/admin/promos" ||
    pathname.startsWith("/admin/promos/")
  );
}

function requiresPromoDesk(pathname: string): boolean {
  return pathname === "/promo" || pathname.startsWith("/promo/");
}

function requiresTeacherOrAdmin(pathname: string): boolean {
  return pathname === "/students" || pathname.startsWith("/students/");
}

function skipsAuth(pathname: string): boolean {
  return (
    isPublicPath(pathname) ||
    pathname.startsWith("/api/") ||
    pathname.startsWith("/_next")
  );
}

async function readSession(request: NextRequest): Promise<SessionPayload | null> {
  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;
  return verifySessionToken(token);
}

/**
 * Cheap cookie gate only. Admin, developer, teacher, and marathon:manage pages call
 * `requireUser` / `requireRole`, which re-read the stored role and ban from `app_users`.
 * A staff `viewAs` cookie can only downgrade the effective role to student or teacher.
 */
function authGuard(
  request: NextRequest,
  session: SessionPayload | null,
): NextResponse | null {
  const { pathname } = request.nextUrl;

  if (session?.role === "parent" && parentMustLeave(pathname)) {
    return redirectOnSite("/parent");
  }

  if (skipsAuth(pathname)) return null;

  if (!session) {
    // Unknown URLs are not protected pages. Let the app render its 404.
    if (!isKnownPage(pathname)) return null;
    const loginUrl = new URL(absoluteSiteUrl("/login"));
    loginUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(loginUrl);
  }

  if (requiresAdmin(pathname) && !isPlatformStaff(session.role)) {
    return redirectOnSite("/");
  }

  if (
    isMarathonManagePath(pathname) &&
    !hasPermission(session.role, "marathon:manage")
  ) {
    return redirectOnSite("/");
  }

  if (
    requiresTeacherOrAdmin(pathname) &&
    session.role !== "teacher" &&
    !isPlatformStaff(session.role)
  ) {
    return redirectOnSite("/");
  }

  if (
    requiresPromoDesk(pathname) &&
    session.role !== "teacher" &&
    !isPlatformStaff(session.role)
  ) {
    return redirectOnSite("/");
  }

  return null;
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const nonce = createRequestNonce();
  const csp = contentSecurityPolicy(nonce, process.env.NODE_ENV !== "production");
  const seal = (response: NextResponse) => {
    const found = attributionFromSearch(request.nextUrl.searchParams);
    const cookieOptions = {
      httpOnly: true,
      sameSite: "lax" as const,
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: ATTRIBUTION_MAX_AGE_SEC,
    };
    if (found.promo) response.cookies.set(PROMO_COOKIE, found.promo, cookieOptions);
    if (found.ref) response.cookies.set(REF_COOKIE, found.ref, cookieOptions);
    response.headers.set("Content-Security-Policy", csp);
    return response;
  };

  if (isBlockedPath(pathname)) {
    return seal(new NextResponse("Not Found", {
      status: 404,
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    }));
  }

  // Chunks and public files skip the session read. A cabinet prefetch still
  // needs it, because the auth guard runs on that path.
  const uncounted = isUncountedRequest(request.method, pathname, request.headers);
  const session =
    uncounted && skipsAuth(pathname) ? null : await readSession(request);
  const ip = clientIp(request.headers);
  const verdict = takeCharges(
    buckets,
    budgetCharges({
      method: request.method,
      pathname,
      headers: request.headers,
      ip,
      userId: session?.userId ?? null,
      role: session?.role ?? null,
    }),
    Date.now(),
  );

  if (!verdict.ok) {
    const action = isServerActionRequest(request.method, request.headers);
    const api = pathname.startsWith("/api/");
    logRateLimit({
      keyType: budgetKeyType(verdict.key),
      userId: session?.userId ?? null,
      role: session?.role ?? null,
      path: pathname,
      action: action ? "server-action" : null,
      count: verdict.count,
      limit: verdict.limit,
      windowMs: BUDGET_WINDOW_MS,
    });
    // Document and RSC never reach this branch.
    // `/api` is JSON. A server-action backstop is the same JSON with
    // Content-Type exactly `text/plain`: Next copies only that body into the
    // thrown Error (`server-action-reducer`). `application/json` becomes the
    // generic "unexpected response" and the wait is lost. Login posts get HTML.
    const body = api || action
      ? rateLimitJson(verdict.retryAfterSec)
      : rateLimitHtml(verdict.retryAfterSec);
    const contentType = api
      ? "application/json; charset=utf-8"
      : action
        ? "text/plain"
        : "text/html; charset=utf-8";
    return seal(new NextResponse(body, {
      status: 429,
      headers: {
        "Content-Type": contentType,
        "Retry-After": String(verdict.retryAfterSec),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    }));
  }

  // A `loading.tsx` sibling turns `redirect()` into HTTP 200 plus a meta refresh.
  const path = normalizePagePath(pathname);
  if (path === "/register/teacher") {
    return seal(NextResponse.redirect(absoluteSiteUrl("/register?role=teacher"), 308));
  }
  const verifyToken = path === "/verify-email"
    ? request.nextUrl.searchParams.get("token")?.trim() ?? ""
    : "";
  if (verifyToken) {
    return seal(
      NextResponse.redirect(
        absoluteSiteUrl(`/api/auth/verify-email?token=${encodeURIComponent(verifyToken)}`),
        307,
      ),
    );
  }

  const authResponse = authGuard(request, session);
  if (authResponse) return seal(authResponse);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-pathname", pathname);
  // Next reads this request header and stamps the nonce on its own scripts.
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  return seal(NextResponse.next({
    request: { headers: requestHeaders },
  }));
}

export const config = {
  matcher: [
    /*
     * Apply to all paths except the image optimizer.
     * Chunks, public files, prefetch, document loads, and RSC reads do not spend the budget.
     */
    "/((?!_next/image).*)",
  ],
};
