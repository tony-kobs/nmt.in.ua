"use server";

import { redirect } from "next/navigation";

import { safeInternalPath } from "@/lib/safeInternalPath";
import {
  attachGuestDiagnostic,
  rememberGuestDiagnostic,
} from "@/modules/diagnostic/attachGuestDiagnostic";
import { verifyPassword } from "./password";
import {
  clearSessionCookie,
  renewSessionCookie,
  requireUser,
  revokeCurrentLoginSession,
  setSessionCookie,
} from "./getCurrentUser";
import { effectiveRole } from "./viewRole";
import { parentAfterLoginPath } from "@/modules/parent-students/parentCabinet";
import { changePassword, ChangePasswordError } from "./changePassword";
import type { ChangePasswordErrorCode } from "./changePassword";
import {
  createUser,
  CreateUserError,
  findUserByEmail,
  findUserById,
  markEmailVerified,
  updateUserPassword,
} from "./users";
import { recordLoginPresence } from "./presence";
import {
  consumeAuthToken,
  countRecentAuthTokens,
} from "./authTokens";
import {
  sendEmailVerificationMail,
  sendPasswordResetMail,
  sendRegistrationVerificationMail,
} from "./emailMessages";
import { claimWebAccount, type ClaimWebAccountCode } from "./claimWebAccount";
import { openMagicLogin } from "./magicLogin";
import { needsEmailVerification } from "./needsEmailVerification";
import {
  removeAvatar,
  uploadAvatar,
  UploadAvatarError,
  type UploadAvatarErrorCode,
} from "./avatar/upload";
import { revalidatePath } from "next/cache";
import type { AuthUser } from "./types";
import {
  loginUserSchema,
  requestResetEmailSchema,
  resetPasswordErrorCode,
  resetPasswordSchema,
} from "@/validations/authValidation";
import { validateSchema } from "@/validations/parse";
import { loginCandidatesFromEmail } from "./loginFromEmail";
import { isTermsConsentChecked } from "./termsConsent";
import {
  validateRegistrationInput,
  type PublicRegistrationError,
} from "./validateRegistration";
import { applySignupAttribution } from "@/modules/promo/attribution";
import { normalizePromoCode, normalizeTeacherRef } from "@/modules/promo/values";

export type LoginErrorCode =
  | "requiredFields"
  | "invalidCredentials"
  | "accountBanned"
  | "emailUnverified";

export type LoginActionState =
  | { status: "idle" }
  | { status: "error", code: LoginErrorCode };

export type RegisterActionState =
  | { status: "idle" }
  | { status: "error", code: PublicRegistrationError | "serverError" };

type LoginActionDeps = {
  findUserByEmail?: typeof findUserByEmail;
  verifyPassword?: typeof verifyPassword;
  recordLoginPresence?: typeof recordLoginPresence;
  setSessionCookie?: typeof setSessionCookie;
  redirectTo?: (path: string) => never;
  cancelDeletion?: (userId: number) => Promise<void>;
  attachGuestDiagnostic?: typeof attachGuestDiagnostic;
};

export async function loginAction(
  _prev: LoginActionState,
  formData: FormData,
  deps: LoginActionDeps = {},
): Promise<LoginActionState> {
  const parsed = validateSchema(loginUserSchema, {
    email: String(formData.get("email") ?? ""),
    password: String(formData.get("password") ?? ""),
  });
  if (!parsed.ok) {
    if (
      parsed.detail.type === "any.required" ||
      parsed.detail.type === "string.empty"
    ) {
      return { status: "error", code: "requiredFields" };
    }
    return { status: "error", code: "invalidCredentials" };
  }
  const { email, password } = parsed.value;
  const nextPath = safeInternalPath(formData.get("next"));

  const lookup = deps.findUserByEmail ?? findUserByEmail;
  const checkPassword = deps.verifyPassword ?? verifyPassword;
  const user = await lookup(email);

  const passwordOk = user ? checkPassword(password, user.passwordHash) : false;
  if (!user || !passwordOk || user.passwordUnset) {
    return { status: "error", code: "invalidCredentials" };
  }

  if (user.isBanned) {
    return { status: "error", code: "accountBanned" };
  }

  if (needsEmailVerification(user)) {
    return { status: "error", code: "emailUnverified" };
  }

  await (deps.recordLoginPresence ?? recordLoginPresence)(user.id);
  try {
    if (deps.cancelDeletion) {
      await deps.cancelDeletion(user.id);
    } else {
      const { cancelDeletionOnLogin } = await import("@/modules/admin-profiles/accountDeletion");
      const { getConnection } = await import("@/lib/db/mysql");
      await cancelDeletionOnLogin(user.id, { getConnection });
    }
  } catch (error) {
    console.error("login: cancel scheduled deletion failed", error);
  }
  await (deps.setSessionCookie ?? setSessionCookie)(user);
  if (user.role === "student") {
    try {
      await applySignupAttribution(user.id);
    } catch (error) {
      console.error("login: attribution failed", error);
    }
  }
  await rememberGuestDiagnostic(user.id, deps.attachGuestDiagnostic);
  const destination = user.role === "parent" ? parentAfterLoginPath(nextPath) : nextPath;
  if (deps.redirectTo) return deps.redirectTo(destination);
  redirect(destination);
}

/**
 * Public self-registration. Creates a student or teacher, sends verify email,
 * does **not** open a session until the email is confirmed.
 * Paid teacher checkout (`/register/teacher`) is hidden for now.
 */
type RegisterActionDeps = {
  createUser?: typeof createUser;
  sendVerificationMail?: typeof sendRegistrationVerificationMail;
  attachGuestDiagnostic?: typeof attachGuestDiagnostic;
  redirectTo?: (path: string) => never;
};

export async function registerAction(
  _prev: RegisterActionState,
  formData: FormData,
  deps: RegisterActionDeps = {},
): Promise<RegisterActionState> {
  const displayName = String(formData.get("displayName") ?? "");
  const email = String(formData.get("email") ?? "");
  const password = String(formData.get("password") ?? "");
  const passwordConfirm = String(formData.get("passwordConfirm") ?? "");

  const roleRaw = String(formData.get("role") ?? "student").trim();
  const role = roleRaw === "teacher" ? "teacher" : "student";

  const termsAccepted = isTermsConsentChecked(formData.get("acceptTerms"));
  const create = deps.createUser ?? createUser;
  let userId: number | null = null;
  let createdEmail = "";
  let createdName = "";
  let fieldError: PublicRegistrationError | null = null;
  for (const login of loginCandidatesFromEmail(email)) {
    const attempt = validateRegistrationInput({
      login,
      displayName,
      email,
      password,
      passwordConfirm,
    });
    if (!attempt.ok) {
      if (attempt.code === "invalidLogin" || attempt.code === "reservedLogin") {
        continue;
      }
      fieldError = attempt.code;
      break;
    }
    if (!termsAccepted) {
      fieldError = "termsRequired";
      break;
    }
    try {
      const user = await create({
        login: attempt.value.login,
        displayName: attempt.value.displayName,
        email: attempt.value.email,
        password: attempt.value.password,
        role,
        termsAccepted: true,
      });
      userId = user.id;
      createdEmail = attempt.value.email;
      createdName = attempt.value.displayName;
      break;
    } catch (error) {
      if (error instanceof CreateUserError && error.code === "login_taken") {
        continue;
      }
      if (error instanceof CreateUserError && error.code === "email_taken") {
        return { status: "error", code: "emailTaken" };
      }
      console.error("registerAction: unexpected error", error);
      return { status: "error", code: "serverError" };
    }
  }

  if (fieldError) return { status: "error", code: fieldError };
  if (userId == null) return { status: "error", code: "serverError" };

  if (role === "student") {
    try {
      const formPromo = normalizePromoCode(formData.get("promo"));
      const formRef = normalizeTeacherRef(formData.get("ref"));
      await applySignupAttribution(userId, {
        ...(formPromo ? { promo: formPromo } : {}),
        ...(formRef ? { ref: formRef } : {}),
      });
    } catch (error) {
      console.error("registerAction: attribution failed", error);
    }
  }

  await rememberGuestDiagnostic(userId, deps.attachGuestDiagnostic);

  let mailed = false;
  try {
    const send = deps.sendVerificationMail ?? sendRegistrationVerificationMail;
    const result = await send({
      userId,
      email: createdEmail,
      displayName: createdName,
    });
    mailed = result.ok;
  } catch (error) {
    console.error("registerAction: send verify mail failed", error);
  }

  const checkEmail = `/register/check-email?email=${encodeURIComponent(createdEmail)}`;
  const destination = mailed ? checkEmail : `${checkEmail}&mail=failed`;
  if (deps.redirectTo) return deps.redirectTo(destination);
  redirect(destination);
}

export type ClaimWebAccountActionState =
  | { status: "idle" }
  | { status: "ok" }
  | { status: "error"; code: ClaimWebAccountCode };

export async function claimWebAccountAction(
  _prev: ClaimWebAccountActionState,
  formData: FormData,
): Promise<ClaimWebAccountActionState> {
  const user = await requireUser();
  const result = await claimWebAccount({
    userId: user.id,
    email: String(formData.get("email") ?? ""),
    password: String(formData.get("password") ?? ""),
    passwordConfirm: String(formData.get("passwordConfirm") ?? ""),
  });
  if (!result.ok) return { status: "error", code: result.code };
  revalidatePath("/account");
  return { status: "ok" };
}

/**
 * One-time web entry from the Telegram marathon button.
 * The page shows a confirm button first, so opening the link does not burn the token.
 */
export async function consumeMagicLoginAction(formData: FormData): Promise<void> {
  const opened = await openMagicLogin(String(formData.get("token") ?? ""));
  if (!opened.ok) redirect(`/login/magic?error=${opened.code}`);
  const user = opened.user;
  try {
    await recordLoginPresence(user.id);
  } catch (error) {
    console.error("magic login presence", error);
  }
  try {
    const { cancelDeletionOnLogin } = await import("@/modules/admin-profiles/accountDeletion");
    const { getConnection } = await import("@/lib/db/mysql");
    await cancelDeletionOnLogin(user.id, { getConnection });
  } catch (error) {
    console.error("magic login: cancel scheduled deletion failed", error);
  }
  await setSessionCookie(user);
  if (user.role === "student") {
    try {
      await applySignupAttribution(user.id);
    } catch (error) {
      console.error("magic login attribution", error);
    }
  }
  try {
    await rememberGuestDiagnostic(user.id);
  } catch (error) {
    console.error("magic login diagnostic", error);
  }
  const nextPath = safeInternalPath(formData.get("next"));
  redirect(user.role === "parent" ? parentAfterLoginPath(nextPath) : nextPath);
}

export async function logoutAction(): Promise<void> {
  try {
    await revokeCurrentLoginSession();
  } catch (error) {
    console.error("logoutAction: session revoke failed", error);
  }
  await clearSessionCookie();
  redirect("/login");
}

export type ChangePasswordActionState =
  | { status: "idle" }
  | { status: "ok" }
  | { status: "error", code: ChangePasswordErrorCode };

export async function changePasswordAction(
  _prev: ChangePasswordActionState,
  formData: FormData,
): Promise<ChangePasswordActionState> {
  const user = await requireUser();

  try {
    await changePassword({
      user,
      currentPassword: String(formData.get("currentPassword") ?? ""),
      newPassword: String(formData.get("newPassword") ?? ""),
      newPasswordConfirm: String(formData.get("newPasswordConfirm") ?? ""),
    });
    return { status: "ok" };
  } catch (error) {
    if (error instanceof ChangePasswordError) {
      return { status: "error", code: error.code };
    }
    console.error("changePasswordAction: unexpected error", error);
    return { status: "error", code: "serverError" };
  }
}

/**
 * Re-issues the session cookie with displayName/login for legacy tokens.
 * Safe to call repeatedly; no-ops when the cookie is already upgraded.
 */
export async function upgradeSessionCookieAction(): Promise<{ ok: boolean }> {
  const { getSessionPayload } = await import("./getCurrentUser");
  const payload = await getSessionPayload();
  if (!payload) return { ok: false };
  if (payload.displayName && payload.login) return { ok: true };

  const user = await findUserById(payload.userId);
  if (!user || user.isBanned) return { ok: false };
  const viewing = effectiveRole(user.role, payload.viewAs) !== user.role;
  const viewAs = viewing ? payload.viewAs ?? null : null;
  const ok = await renewSessionCookie(
    { ...user, role: effectiveRole(user.role, viewAs) },
    { viewAs },
  );
  return { ok };
}

export type UploadAvatarActionState =
  | { status: "idle" }
  | { status: "ok" }
  | { status: "error", code: UploadAvatarErrorCode };

function profileWithoutAvatar(user: AuthUser): AuthUser {
  return {
    id: user.id,
    login: user.login,
    displayName: user.displayName,
    role: user.role,
    email: user.email,
    emailVerified: user.emailVerified,
    isBanned: user.isBanned,
  };
}

export async function uploadAvatarAction(
  _prev: UploadAvatarActionState,
  formData: FormData,
): Promise<UploadAvatarActionState> {
  const user = await requireUser();

  try {
    const avatarRev = await uploadAvatar({
      user,
      file: formData.get("avatar"),
    });
    const renewed = await renewSessionCookie({ ...user, avatarRev });
    if (!renewed) {
      console.error(
        "uploadAvatarAction: renewSessionCookie failed after a successful upload",
      );
    }
    revalidatePath("/", "layout");
    return { status: "ok" };
  } catch (error) {
    if (error instanceof UploadAvatarError) {
      return { status: "error", code: error.code };
    }
    console.error("uploadAvatarAction: unexpected error", error);
    return { status: "error", code: "serverError" };
  }
}

export async function removeAvatarAction(
  _prev: UploadAvatarActionState,
  _formData: FormData,
): Promise<UploadAvatarActionState> {
  const user = await requireUser();

  try {
    await removeAvatar(user);
    const renewed = await renewSessionCookie(profileWithoutAvatar(user));
    if (!renewed) {
      console.error(
        "removeAvatarAction: renewSessionCookie failed after a successful removal",
      );
    }
    revalidatePath("/", "layout");
    return { status: "ok" };
  } catch (error) {
    if (error instanceof UploadAvatarError) {
      return { status: "error", code: error.code };
    }
    console.error("removeAvatarAction: unexpected error", error);
    return { status: "error", code: "serverError" };
  }
}

export type ResendVerifyActionState =
  | { status: "idle" }
  | { status: "ok" }
  | { status: "error", code: "invalid_email" | "rate_limited" | "generic" };

export async function resendVerificationAction(
  _prev: ResendVerifyActionState,
  formData: FormData,
): Promise<ResendVerifyActionState> {
  const parsed = validateSchema(requestResetEmailSchema, {
    email: String(formData.get("email") ?? ""),
  });
  if (!parsed.ok) return { status: "error", code: "invalid_email" };
  const { email } = parsed.value;

  const user = await findUserByEmail(email);
  if (!user || user.emailVerified || user.isBanned) {
    return { status: "ok" };
  }

  const recent = await countRecentAuthTokens(
    user.id,
    "email_verify",
    15 * 60 * 1000,
  );
  if (recent >= 3) {
    return { status: "error", code: "rate_limited" };
  }

  try {
    const mailed = await sendEmailVerificationMail({
      userId: user.id,
      email: user.email ?? email,
      displayName: user.displayName,
    });
    if (!mailed.ok) return { status: "error", code: "generic" };
  } catch (error) {
    console.error("resendVerificationAction failed", error);
    return { status: "error", code: "generic" };
  }
  return { status: "ok" };
}

export type VerifyEmailActionState =
  | { status: "ok" }
  | { status: "error"; code: "invalid" | "expired" | "used" | "generic" };

type VerifyEmailDeps = {
  consumeAuthToken?: typeof consumeAuthToken;
  findUserById?: typeof findUserById;
  markEmailVerified?: typeof markEmailVerified;
  recordLoginPresence?: typeof recordLoginPresence;
  setSessionCookie?: typeof setSessionCookie;
  attachGuestDiagnostic?: typeof attachGuestDiagnostic;
};

/** Call from the client (or a Route Handler). Cookie writes fail in RSC render. */
export async function verifyEmailAction(
  token: string,
  deps: VerifyEmailDeps = {},
): Promise<VerifyEmailActionState> {
  const consume = deps.consumeAuthToken ?? consumeAuthToken;
  const findUser = deps.findUserById ?? findUserById;
  const markVerified = deps.markEmailVerified ?? markEmailVerified;
  const recordPresence = deps.recordLoginPresence ?? recordLoginPresence;
  const openSession = deps.setSessionCookie ?? setSessionCookie;
  try {
    const consumed = await consume(token, "email_verify");
    if (!consumed.ok) {
      // Strict Mode / email prefetch can consume the token twice in one click.
      // If the account is already verified, treat a reused link as success.
      if (consumed.code === "used" && consumed.userId) {
        const user = await findUser(consumed.userId);
        if (user?.emailVerified && !user.isBanned) {
          await recordPresence(user.id);
          await openSession(user);
          await rememberGuestDiagnostic(user.id, deps.attachGuestDiagnostic);
          return { status: "ok" };
        }
      }
      return { status: "error", code: consumed.code };
    }
    await markVerified(consumed.userId);
    const user = await findUser(consumed.userId);
    if (user && !user.isBanned) {
      await recordPresence(user.id);
      await openSession(user);
    }
    if (user) {
      await rememberGuestDiagnostic(user.id, deps.attachGuestDiagnostic);
    }
    return { status: "ok" };
  } catch (error) {
    console.error("verifyEmailAction failed", error);
    return { status: "error", code: "generic" };
  }
}

export type ForgotPasswordActionState =
  | { status: "idle" }
  | { status: "ok" }
  | { status: "error", code: "invalid_email" | "rate_limited" | "generic" };

export async function forgotPasswordAction(
  _prev: ForgotPasswordActionState,
  formData: FormData,
): Promise<ForgotPasswordActionState> {
  const parsed = validateSchema(requestResetEmailSchema, {
    email: String(formData.get("email") ?? ""),
  });
  if (!parsed.ok) return { status: "error", code: "invalid_email" };
  const { email } = parsed.value;

  const user = await findUserByEmail(email);
  if (!user || user.isBanned || !user.emailVerified) {
    return { status: "ok" };
  }

  const recent = await countRecentAuthTokens(
    user.id,
    "password_reset",
    15 * 60 * 1000,
  );
  if (recent >= 3) {
    return { status: "error", code: "rate_limited" };
  }

  try {
    const mailed = await sendPasswordResetMail({
      userId: user.id,
      email: user.email ?? email,
      displayName: user.displayName,
    });
    if (!mailed.ok) return { status: "error", code: "generic" };
  } catch (error) {
    console.error("forgotPasswordAction failed", error);
    return { status: "error", code: "generic" };
  }
  return { status: "ok" };
}

export type ResetPasswordActionState =
  | { status: "idle" }
  | { status: "ok" }
  | {
      status: "error";
      code:
        | "invalid_token"
        | "expired"
        | "used"
        | "passwordTooShort"
        | "passwordTooLong"
        | "passwordMismatch"
        | "generic";
    };

export async function resetPasswordAction(
  _prev: ResetPasswordActionState,
  formData: FormData,
): Promise<ResetPasswordActionState> {
  const parsed = validateSchema(resetPasswordSchema, {
    token: String(formData.get("token") ?? ""),
    password: String(formData.get("password") ?? ""),
    passwordConfirm: String(formData.get("passwordConfirm") ?? ""),
  });
  if (!parsed.ok) {
    return { status: "error", code: resetPasswordErrorCode(parsed.detail) };
  }
  const { token, password } = parsed.value;

  try {
    const consumed = await consumeAuthToken(token, "password_reset");
    if (!consumed.ok) {
      if (consumed.code === "expired") {
        return { status: "error", code: "expired" };
      }
      if (consumed.code === "used") {
        return { status: "error", code: "used" };
      }
      return { status: "error", code: "invalid_token" };
    }
    await updateUserPassword(consumed.userId, password);
    return { status: "ok" };
  } catch (error) {
    console.error("resetPasswordAction failed", error);
    return { status: "error", code: "generic" };
  }
}
