/**
 * In-memory request budget for the edge proxy.
 *
 * A school NAT is one IP and many students. API traffic for a signed-in user is
 * counted on that user, with a separate per-IP ceiling large enough for a class.
 * Login and password forms stay a tight per-IP limit. Prefetch, Next chunks,
 * and public files are not counted.
 *
 * Document navigations and RSC reads are not blocked. A 429 on those requests
 * is the raw browser page ("Too Many Requests") or a broken flight that the
 * client turns into the error boundary. Server actions are counted here only as
 * a high backstop. The limit a person actually hits on content edits is applied
 * inside the action (`takeContentActionBudget`), which returns a typed result
 * Next can deliver. A proxy 429 is not an action result.
 */

export const BUDGET_WINDOW_MS = 60_000;

/** Credential forms (login, register, reset). Per IP. */
export const LIMIT_AUTH_IP = 20;

/**
 * Non-action POST that is not `/api` (rare). Document and RSC GETs do not use it.
 * Per signed-in user, or per IP for a guest.
 */
export const LIMIT_PAGE_ACTOR = 180;

/** Content-editing server actions for a teacher, admin, or developer. Per user. */
export const LIMIT_ACTION_CONTENT_STAFF = 600;

/** Server actions for every other role, and the non-staff proxy backstop. Per user. */
export const LIMIT_ACTION_ACTOR = 180;

/**
 * Proxy backstop for a teacher, admin, or developer. Above the content-action
 * limit so the action returns a typed result before this ceiling answers 429.
 */
export const LIMIT_ACTION_PROXY_STAFF = 1_200;

/** `/api/*` such as presence and avatars. Per signed-in user, or per IP for a guest. */
export const LIMIT_API_ACTOR = 60;

/**
 * Shared ceiling for signed-in page traffic from one IP.
 * 100 students × a busy minute of answers and refreshes, with headroom.
 */
export const LIMIT_PAGE_IP = 8_000;

/** Shared ceiling for signed-in API traffic and inbound webhooks from one IP. */
export const LIMIT_API_IP = 2_000;

/** Shared ceiling for server-action posts from one IP (a class, not one student). */
export const LIMIT_ACTION_IP = 8_000;

export const MAX_BUCKETS = 5_000;

export type BudgetCharge = {
  key: string;
  limit: number;
};

export type BudgetBucket = {
  count: number;
  resetAt: number;
};

const PUBLIC_ASSET =
  /\.(?:webp|avif|png|jpe?g|gif|svg|ico|woff2?|ttf|otf|css|js|map|json|txt|xml|webmanifest)$/i;

/** Files shipped in /public — images, fonts, manifest. */
export function isPublicAsset(pathname: string): boolean {
  return PUBLIC_ASSET.test(pathname);
}

function isAuthPath(pathname: string): boolean {
  return (
    pathname === "/login" ||
    pathname.startsWith("/login/") ||
    pathname === "/register" ||
    pathname.startsWith("/register/") ||
    pathname === "/verify-email" ||
    pathname.startsWith("/verify-email/") ||
    pathname === "/keep-account" ||
    pathname.startsWith("/keep-account/") ||
    pathname === "/forgot-password" ||
    pathname.startsWith("/forgot-password/") ||
    pathname === "/reset-password" ||
    pathname.startsWith("/reset-password/")
  );
}

/** Payment and Telegram callbacks are not a student's session. */
function isMachineApi(pathname: string): boolean {
  return (
    pathname === "/api/payments/wayforpay/webhook" ||
    pathname === "/api/telegram/webhook" ||
    pathname === "/api/telegram/notifications/process" ||
    pathname === "/api/marathon/notifications/process" ||
    pathname === "/api/marathon/notifications/health" ||
    pathname === "/api/marathon/stats"
  );
}

function isPrefetch(headers: Headers): boolean {
  if (headers.get("next-router-prefetch") === "1") return true;
  if (headers.get("next-router-segment-prefetch")) return true;
  const purpose = headers.get("purpose") ?? headers.get("sec-purpose");
  return purpose?.toLowerCase().includes("prefetch") ?? false;
}

/** Flight request (`RSC: 1` or `Accept: text/x-component`). Prefetch is separate. */
export function isRscRequest(headers: Headers): boolean {
  if (headers.get("rsc") === "1") return true;
  const accept = headers.get("accept") ?? "";
  return accept.includes("text/x-component");
}

/** Full page load: GET/HEAD, not an API call, not a flight, not a prefetch. */
export function isDocumentRequest(
  method: string,
  pathname: string,
  headers: Headers,
): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  if (pathname.startsWith("/api/") || pathname.startsWith("/_next/")) return false;
  if (isPublicAsset(pathname) || isPrefetch(headers) || isRscRequest(headers)) {
    return false;
  }
  return true;
}

/**
 * Server Action POST. The header value is an opaque id, not a function name,
 * so logs use the action name from the action layer instead of this header.
 */
export function isServerActionRequest(method: string, headers: Headers): boolean {
  if (method !== "POST") return false;
  const id = headers.get("next-action");
  return typeof id === "string" && id.length > 0;
}

export type RequestClass =
  | "asset"
  | "prefetch"
  | "document"
  | "rsc"
  | "action"
  | "api"
  | "auth"
  | "mutation";

/** How the proxy classifies a hit before it decides whether to charge a bucket. */
export function classifyRequest(
  method: string,
  pathname: string,
  headers: Headers,
): RequestClass {
  if (pathname.startsWith("/_next/") || isPublicAsset(pathname)) return "asset";
  if ((method === "GET" || method === "HEAD") && isPrefetch(headers)) return "prefetch";
  if (isAuthPath(pathname)) return "auth";
  if (pathname.startsWith("/api/")) return "api";
  if (isServerActionRequest(method, headers)) return "action";
  if (
    (method === "GET" || method === "HEAD") &&
    isRscRequest(headers) &&
    !pathname.startsWith("/api/")
  ) {
    return "rsc";
  }
  if (isDocumentRequest(method, pathname, headers)) return "document";
  return "mutation";
}

/** True when this hit must not spend a budget slot. */
export function isUncountedRequest(
  method: string,
  pathname: string,
  headers: Headers,
): boolean {
  const kind = classifyRequest(method, pathname, headers);
  return kind === "asset" || kind === "prefetch" || kind === "document" || kind === "rsc";
}

function isContentStaffRole(role: string | null | undefined): boolean {
  return role === "teacher" || role === "admin" || role === "dev";
}

function actionProxyLimit(role: string | null | undefined): number {
  return isContentStaffRole(role) ? LIMIT_ACTION_PROXY_STAFF : LIMIT_ACTION_ACTOR;
}

/**
 * Slots to consume for this request. Empty when the request is uncounted.
 * A signed-in user spends a personal slot and an IP ceiling slot. Both must pass.
 */
export function budgetCharges(input: {
  method: string;
  pathname: string;
  headers: Headers;
  ip: string;
  userId: number | null;
  /** Effective session role. Staff get a higher server-action backstop. */
  role?: string | null;
}): BudgetCharge[] {
  const { method, pathname, headers, ip, userId, role = null } = input;
  if (isUncountedRequest(method, pathname, headers)) return [];

  if (isAuthPath(pathname)) {
    return [{ key: `auth:ip:${ip}`, limit: LIMIT_AUTH_IP }];
  }

  if (isMachineApi(pathname)) {
    return [{ key: `api:ip:${ip}`, limit: LIMIT_API_IP }];
  }

  if (pathname.startsWith("/api/")) {
    if (userId) {
      return [
        { key: `api:user:${userId}`, limit: LIMIT_API_ACTOR },
        { key: `api:ip:${ip}`, limit: LIMIT_API_IP },
      ];
    }
    return [{ key: `api:guest:${ip}`, limit: LIMIT_API_ACTOR }];
  }

  if (isServerActionRequest(method, headers)) {
    const limit = actionProxyLimit(role);
    if (userId) {
      return [
        { key: `edge-action:user:${userId}`, limit },
        { key: `edge-action:ip:${ip}`, limit: LIMIT_ACTION_IP },
      ];
    }
    return [{ key: `edge-action:guest:${ip}`, limit: LIMIT_ACTION_ACTOR }];
  }

  if (userId) {
    return [
      { key: `page:user:${userId}`, limit: LIMIT_PAGE_ACTOR },
      { key: `page:ip:${ip}`, limit: LIMIT_PAGE_IP },
    ];
  }

  return [{ key: `page:guest:${ip}`, limit: LIMIT_PAGE_ACTOR }];
}

export function pruneBuckets(
  buckets: Map<string, BudgetBucket>,
  now: number,
  maxBuckets = MAX_BUCKETS,
) {
  if (buckets.size < maxBuckets) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
  if (buckets.size < maxBuckets) return;
  const keys = [...buckets.keys()].slice(0, Math.floor(buckets.size / 2));
  for (const key of keys) buckets.delete(key);
}

export type BudgetVerdict =
  | { ok: true }
  | {
      ok: false;
      retryAfterSec: number;
      key: string;
      count: number;
      limit: number;
      windowMs: number;
    };

/**
 * Consumes every charge, or none. Returns seconds for `Retry-After` when blocked,
 * plus the bucket that blocked so the log can name its type without storing the key.
 */
export function takeCharges(
  buckets: Map<string, BudgetBucket>,
  charges: BudgetCharge[],
  now: number,
  windowMs = BUDGET_WINDOW_MS,
): BudgetVerdict {
  if (charges.length === 0) return { ok: true };

  pruneBuckets(buckets, now);

  let blocked: {
    key: string;
    resetAt: number;
    count: number;
    limit: number;
  } | null = null;
  for (const charge of charges) {
    const current = buckets.get(charge.key);
    if (current && current.resetAt > now && current.count >= charge.limit) {
      if (blocked === null || current.resetAt > blocked.resetAt) {
        blocked = {
          key: charge.key,
          resetAt: current.resetAt,
          count: current.count,
          limit: charge.limit,
        };
      }
    }
  }
  if (blocked !== null) {
    return {
      ok: false,
      retryAfterSec: Math.max(1, Math.ceil((blocked.resetAt - now) / 1000)),
      key: blocked.key,
      count: blocked.count,
      limit: blocked.limit,
      windowMs,
    };
  }

  for (const charge of charges) {
    const current = buckets.get(charge.key);
    if (!current || current.resetAt <= now) {
      buckets.set(charge.key, { count: 1, resetAt: now + windowMs });
      continue;
    }
    current.count += 1;
  }
  return { ok: true };
}
