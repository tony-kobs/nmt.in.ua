import "server-only";

import { clearGuestCookie } from "@/modules/auth/guestToken";
import {
  claimGuestProgress,
  EMPTY_CLAIM,
  type ClaimGuestProgressResult,
} from "./claimGuestProgress";

type AttachGuestDiagnosticDeps = {
  claimGuestProgress?: typeof claimGuestProgress;
  clearGuestCookie?: typeof clearGuestCookie;
};

/**
 * Saves a guest diagnostic onto an account and drops `nmt_guest` only when
 * every guest row moved. No cookie and no claimable rows: nothing is written
 * and the cookie stays, so a later attempt on this browser is unchanged.
 *
 * Call this from every path that opens an account session (password login,
 * registration, email confirmation). There is no Google sign-in in this
 * repo; a future OAuth callback has to call the same function after the
 * account id is known.
 */
export async function attachGuestDiagnostic(
  userId: number,
  deps: AttachGuestDiagnosticDeps = {},
): Promise<ClaimGuestProgressResult> {
  if (!Number.isInteger(userId) || userId <= 0) return EMPTY_CLAIM;

  const claim = deps.claimGuestProgress ?? claimGuestProgress;
  const result = await claim(userId);
  if (result.claimed && result.pendingGuestRows === 0) {
    const clear = deps.clearGuestCookie ?? clearGuestCookie;
    await clear();
  }
  return result;
}

/** Auth must still succeed when the diagnostic tables are down. */
export async function rememberGuestDiagnostic(
  userId: number,
  attach: typeof attachGuestDiagnostic = attachGuestDiagnostic,
): Promise<void> {
  try {
    await attach(userId);
  } catch (error) {
    console.error("rememberGuestDiagnostic failed", error);
  }
}
