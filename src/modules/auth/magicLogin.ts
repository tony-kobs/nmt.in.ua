import "server-only";

import { safeInternalPath } from "@/lib/safeInternalPath";
import { consumeAuthToken } from "./authTokens";
import type { AuthUser } from "./types";
import { findUserById } from "./users";

/** Path the bot puts in the one-time login message. The page does not consume the token. */
export function magicLoginPath(rawToken: string, nextPath: string): string {
  const params = new URLSearchParams();
  params.set("token", rawToken);
  params.set("next", safeInternalPath(nextPath));
  return `/login/magic?${params.toString()}`;
}

export type OpenMagicLoginResult =
  | { ok: true; user: AuthUser }
  | { ok: false; code: "invalid" | "expired" | "used" | "banned" };

/**
 * Checks the stored hash, marks the token used, and returns the account.
 * A second call with the same token fails. A banned account still consumes
 * the token so a leaked link cannot be retried after a block.
 */
export async function openMagicLogin(
  rawToken: string,
  deps: {
    consume?: typeof consumeAuthToken;
    findUser?: typeof findUserById;
  } = {},
): Promise<OpenMagicLoginResult> {
  const consume = deps.consume ?? consumeAuthToken;
  const findUser = deps.findUser ?? findUserById;
  const consumed = await consume(rawToken, "magic_login");
  if (!consumed.ok) return { ok: false, code: consumed.code };
  const user = await findUser(consumed.userId);
  if (!user) return { ok: false, code: "invalid" };
  if (user.isBanned) return { ok: false, code: "banned" };
  return { ok: true, user };
}
