import { RATE_LIMIT_ERROR } from "@/lib/rateLimit";

/** Body for `/api` and for a server-action backstop. The client parses `retryAfterSec`. */
export function rateLimitJson(retryAfterSec: number): string {
  return JSON.stringify({
    error: RATE_LIMIT_ERROR,
    retryAfterSec,
  });
}

/**
 * Document POST (login and other non-action forms). A full HTML page, not the
 * plain text "Too Many Requests" the browser shows as a raw page.
 */
export function rateLimitHtml(retryAfterSec: number): string {
  const seconds = String(Math.max(1, Math.ceil(retryAfterSec)));
  const text = `Забагато запитів поспіль. Зачекай ${seconds} с і спробуй ще раз.`;
  return `<!DOCTYPE html><html lang="uk"><head><meta charset="utf-8"><title>Забагато запитів</title></head><body><p>${text}</p></body></html>`;
}
