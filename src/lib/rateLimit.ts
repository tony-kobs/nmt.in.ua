/**
 * Shared rate-limit shape for a server action result and for a proxy 429 body.
 *
 * Next.js does not treat an HTTP 429 as an action result. `callServer` requires
 * `text/x-component`. A proxy 429 (plain text or JSON) rejects the action promise
 * and the nearest `error.tsx` renders «Формула зламалась на півдорозі».
 * Content edits therefore return this object from the action itself (HTTP 200,
 * normal flight). The proxy still answers `/api` and a high action backstop
 * with JSON of the same fields, and the client parser below reads either form.
 */

export type RateLimited = {
  status: "rate_limited";
  retryAfterSec: number;
};

export const RATE_LIMIT_ERROR = "rate_limited";

export type RateLimitLogEvent = {
  keyType: "user" | "ip";
  userId: number | null;
  role: string | null;
  path: string | null;
  action: string | null;
  count: number;
  limit: number;
  windowMs: number;
};

export function isContentStaffRole(role: string | null | undefined): boolean {
  return role === "teacher" || role === "admin" || role === "dev";
}

export function isRateLimited(value: unknown): value is RateLimited {
  if (!value || typeof value !== "object") return false;
  const record = value as { status?: unknown; retryAfterSec?: unknown };
  return (
    record.status === "rate_limited" &&
    typeof record.retryAfterSec === "number" &&
    Number.isFinite(record.retryAfterSec) &&
    record.retryAfterSec >= 1
  );
}

/** Seconds from `{ status: "rate_limited" }`, or null when this is a normal result. */
export function rateLimitSeconds(value: unknown): number | null {
  if (!isRateLimited(value)) return null;
  return Math.ceil(value.retryAfterSec);
}

/**
 * Seconds when Next rejected the action because the proxy returned JSON
 * `{ "error": "rate_limited", "retryAfterSec": N }`. Other failures stay null
 * so a 500 still reaches the error boundary.
 */
export function thrownRateLimitSeconds(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const message =
    "message" in error && typeof error.message === "string" ? error.message : "";
  if (!message.includes(RATE_LIMIT_ERROR)) return null;
  const match = message.match(/"retryAfterSec"\s*:\s*(\d+)/);
  const seconds = match ? Number(match[1]) : 1;
  if (!Number.isFinite(seconds) || seconds < 1) return 1;
  return Math.ceil(seconds);
}

/** `user` when the bucket is keyed by account id. IP and guest buckets stay `ip`. */
export function budgetKeyType(key: string): "user" | "ip" {
  return key.includes(":user:") ? "user" : "ip";
}

/** One JSON line. The key itself is omitted: an IP key would be an address. */
export function formatRateLimitLog(event: RateLimitLogEvent): string {
  return JSON.stringify({
    msg: "rate_limit",
    keyType: event.keyType,
    userId: event.userId,
    role: event.role,
    path: event.path,
    action: event.action,
    count: event.count,
    limit: event.limit,
    windowMs: event.windowMs,
  });
}

export function logRateLimit(
  event: RateLimitLogEvent,
  write: (line: string) => void = (line) => {
    console.warn(line);
  },
) {
  write(formatRateLimitLog(event));
}

/** Path only. Query strings can carry tokens, so they never reach the log. */
export function pathForLog(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const path = raw.split("?")[0]?.trim() ?? "";
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  return path.slice(0, 200);
}
