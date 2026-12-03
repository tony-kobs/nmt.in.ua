import "server-only";

import type { SqlConnection } from "@/lib/db/mysql";
import { sendRegistrationVerificationMail } from "./emailMessages";
import { hashPassword } from "./password";
import { ensureAuthSchema } from "./users";
import {
  PASSWORD_MAX_LEN,
  PASSWORD_MIN_LEN,
  isValidEmailAddress,
} from "./validateRegistration";

export type ClaimWebAccountCode =
  | "requiredFields"
  | "invalidEmail"
  | "passwordTooShort"
  | "passwordTooLong"
  | "passwordMismatch"
  | "emailTaken"
  | "alreadyWeb"
  | "server";

export type ClaimWebAccountResult =
  | { ok: true; email: string }
  | { ok: false; code: ClaimWebAccountCode };

type ClaimInput = {
  userId: number;
  email: string;
  password: string;
  passwordConfirm: string;
};

type ClaimDeps = {
  getConnection?: () => Promise<SqlConnection>;
  sendVerificationMail?: typeof sendRegistrationVerificationMail;
};

function mysqlErrno(error: unknown): number | null {
  if (!error || typeof error !== "object" || !("errno" in error)) return null;
  const errno = Number((error as { errno?: unknown }).errno);
  return Number.isInteger(errno) ? errno : null;
}

function validate(input: ClaimInput): { ok: false; code: ClaimWebAccountCode } | { email: string; password: string } {
  const email = input.email.trim().toLowerCase();
  const password = input.password;
  const confirm = input.passwordConfirm;
  if (!email || !password || !confirm) return { ok: false, code: "requiredFields" };
  if (!isValidEmailAddress(email)) return { ok: false, code: "invalidEmail" };
  if (password.length < PASSWORD_MIN_LEN) return { ok: false, code: "passwordTooShort" };
  if (password.length > PASSWORD_MAX_LEN) return { ok: false, code: "passwordTooLong" };
  if (password !== confirm) return { ok: false, code: "passwordMismatch" };
  return { email, password };
}

async function loadConnection(): Promise<SqlConnection> {
  const { getConnection } = await import("@/lib/db/mysql");
  return getConnection();
}

/**
 * Turns a Telegram shadow profile into a web login.
 * Does not merge with an account that already owns the email: that person
 * should sign in there, or ask support to move the Telegram link.
 */
export async function claimWebAccount(
  input: ClaimInput,
  deps: ClaimDeps = {},
): Promise<ClaimWebAccountResult> {
  const validated = validate(input);
  if ("code" in validated) return validated;
  if (!Number.isInteger(input.userId) || input.userId <= 0) {
    return { ok: false, code: "server" };
  }

  const getConnection = deps.getConnection ?? loadConnection;
  await ensureAuthSchema({ getConnection });
  const connection = await getConnection();
  let displayName = "";
  try {
    await connection.beginTransaction();
    const rows = await connection.query<{
      id: number;
      email: string | null;
      password_unset: number | boolean | string | null;
      is_banned: number | boolean | string | null;
      display_name: string;
    }>(
      `SELECT id, email, password_unset, is_banned, display_name
       FROM app_users WHERE id = ? LIMIT 1 FOR UPDATE`,
      [input.userId],
    );
    const row = rows[0];
    const unset = row?.password_unset === true || row?.password_unset === 1 || row?.password_unset === "1";
    const banned = row?.is_banned === true || row?.is_banned === 1 || row?.is_banned === "1";
    const hasEmail = typeof row?.email === "string" && row.email.trim().length > 0;
    if (!row || banned) {
      await connection.rollback();
      return { ok: false, code: "server" };
    }
    if (!unset || hasEmail) {
      await connection.rollback();
      return { ok: false, code: "alreadyWeb" };
    }
    const taken = await connection.query<{ id: number }>(
      `SELECT id FROM app_users WHERE email = ? AND id <> ? LIMIT 1`,
      [validated.email, input.userId],
    );
    if (taken[0]) {
      await connection.rollback();
      return { ok: false, code: "emailTaken" };
    }
    const updated = await connection.execute(
      `UPDATE app_users
       SET email = ?,
           password_hash = ?,
           password_unset = 0,
           email_verify_required = 1,
           email_verified_at = NULL
       WHERE id = ? AND email IS NULL AND password_unset = 1`,
      [validated.email, hashPassword(validated.password), input.userId],
    );
    if (updated.affectedRows !== 1) {
      await connection.rollback();
      return { ok: false, code: "alreadyWeb" };
    }
    displayName = row.display_name;
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // The update failed before the transaction opened, or the socket is gone.
    }
    if (mysqlErrno(error) === 1062) return { ok: false, code: "emailTaken" };
    console.error("claimWebAccount", error);
    return { ok: false, code: "server" };
  } finally {
    connection.release();
  }

  try {
    const send = deps.sendVerificationMail ?? sendRegistrationVerificationMail;
    await send({
      userId: input.userId,
      email: validated.email,
      displayName: displayName.trim() || validated.email,
    });
  } catch (error) {
    console.error("claimWebAccount mail", error);
  }
  return { ok: true, email: validated.email };
}
