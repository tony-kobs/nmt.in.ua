/**
 * Marketing / auth / diagnostic routes that return 200 without a session.
 * Keep in sync with the auth-guard allowlist in `src/proxy.ts`.
 */
export const PUBLIC_PAGE_PATHS = [
  "/",
  "/welcome",
  "/login",
  "/register",
  "/verify-email",
  "/keep-account",
  "/forgot-password",
  "/reset-password",
  "/diagnostic",
  "/nmt/temy",
  "/interns/BUT39",
  "/rules",
  "/privacy",
  "/t",
] as const;
