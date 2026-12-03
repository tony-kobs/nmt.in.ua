"use client";

import { useActionState, useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import clsx from "clsx";
import {
  registerAction,
  type RegisterActionState,
} from "@/modules/auth/actions";
import {
  isValidEmailAddress,
  PASSWORD_MAX_LEN,
  PASSWORD_MIN_LEN,
} from "@/modules/auth/validateRegistration";
import type { RegisterRole } from "../RegisterRolePicker/RegisterRolePicker";
import { isTermsConsentChecked } from "@/modules/auth/termsConsent";
import { focusNamedControl } from "../focusFormError";
import { PasswordInput } from "../PasswordInput/PasswordInput";
import { TermsConsentField } from "../TermsConsentField/TermsConsentField";
import css from "../auth.module.css";

const REGISTER_ERROR_FIELD: Record<string, string> = {
  requiredFields: "displayName",
  invalidDisplayName: "displayName",
  invalidEmail: "email",
  emailTaken: "email",
  passwordTooShort: "password",
  passwordTooLong: "password",
  passwordMismatch: "passwordConfirm",
  termsRequired: "acceptTerms",
};

const INITIAL: RegisterActionState = { status: "idle" };

export type RegisterAttribution = {
  promo: string | null;
  promoStatus: "absent" | "usable" | "unusable" | "unknown";
  promoDays: number | null;
  ref: string | null;
  teacherName: string | null;
};

type RegisterFormProps = {
  nextPath: string;
  role: RegisterRole;
  /** Set when arriving via `/register?from=diagnostic` or the login tab on
   * that same visit. Copy only: the result is saved from the guest cookie. */
  from?: "diagnostic";
  attribution?: RegisterAttribution | null;
};

export function RegisterForm({ nextPath, role, from, attribution }: RegisterFormProps) {
  const t = useTranslations("RegisterForm");
  const [state, formAction, pending] = useActionState(registerAction, INITIAL);
  const isTeacher = role === "teacher";
  const formRef = useRef<HTMLFormElement>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);
  const [emailInvalid, setEmailInvalid] = useState(false);
  const [termsMissing, setTermsMissing] = useState(false);
  const termsInvalid =
    termsMissing || (state.status === "error" && state.code === "termsRequired");

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    const data = new FormData(event.currentTarget);
    const email = String(data.get("email") ?? "");
    const emailOk = isValidEmailAddress(email);
    const termsOk = isTermsConsentChecked(data.get("acceptTerms"));
    if (!emailOk || !termsOk) {
      event.preventDefault();
      setEmailInvalid(!emailOk);
      setTermsMissing(!termsOk);
      if (!emailOk) focusNamedControl(formRef.current, "email");
      else focusNamedControl(formRef.current, "acceptTerms");
      return;
    }
    setEmailInvalid(false);
    setTermsMissing(false);
  }

  function onEmailInvalid(event: FormEvent<HTMLInputElement>) {
    if (event.currentTarget.validity.valueMissing) return;
    event.preventDefault();
    setEmailInvalid(true);
  }

  useEffect(() => {
    if (state.status !== "error") return;
    const field = REGISTER_ERROR_FIELD[state.code];
    if (field && focusNamedControl(formRef.current, field)) return;
    alertRef.current?.focus();
  }, [state]);

  return (
    <>
      <header className={css.intro}>
        <h1 className={css.title}>
          {isTeacher ? t("titleTeacher") : t("title")}
        </h1>
        <p className={css.lead}>
          {isTeacher
            ? t("leadTeacher")
            : from === "diagnostic"
              ? t("leadFromDiagnostic")
              : t("lead")}
        </p>
      </header>

      {!isTeacher && attribution?.promo && attribution.promoStatus === "usable" ? (
        <p className={clsx(css.alert, css.alertNotice)} role="status">
          {t("promoBanner", { code: attribution.promo, days: attribution.promoDays ?? 0 })}
        </p>
      ) : null}
      {!isTeacher && attribution?.promo && attribution.promoStatus === "unknown" ? (
        <p className={clsx(css.alert, css.alertNotice)} role="status">
          {t("promoBannerPlain", { code: attribution.promo })}
        </p>
      ) : null}
      {!isTeacher && attribution?.promo && attribution.promoStatus === "unusable" ? (
        <p className={clsx(css.alert, css.alertNotice)} role="status">
          {t("promoBannerInvalid", { code: attribution.promo })}
        </p>
      ) : null}
      {!isTeacher && attribution?.teacherName ? (
        <p className={clsx(css.alert, css.alertNotice)} role="status">
          {t("refBanner", { name: attribution.teacherName })}
        </p>
      ) : null}

      <form ref={formRef} className={css.form} action={formAction} onSubmit={onSubmit}>
        <input type="hidden" name="next" value={nextPath} />
        <input type="hidden" name="from" value={from ?? ""} />
        <input type="hidden" name="role" value={role} />
        {attribution?.promo ? <input type="hidden" name="promo" value={attribution.promo} /> : null}
        {attribution?.ref ? <input type="hidden" name="ref" value={attribution.ref} /> : null}

        <label className={css.field}>
          <span className={css.label}>{t("displayName")}</span>
          <input
            className={css.input}
            name="displayName"
            autoComplete="name"
            required
            minLength={2}
            maxLength={100}
            disabled={pending}
          />
        </label>

        <label className={css.field}>
          <span className={css.label}>{t("email")}</span>
          <input
            className={css.input}
            type="text"
            inputMode="email"
            name="email"
            autoComplete="email"
            spellCheck={false}
            required
            maxLength={255}
            disabled={pending}
            aria-invalid={emailInvalid || undefined}
            onInvalid={onEmailInvalid}
            onChange={() => setEmailInvalid(false)}
          />
          <span className={css.hint}>{t("emailHint")}</span>
        </label>

        <label className={css.field}>
          <span className={css.label}>{t("password")}</span>
          <PasswordInput
            name="password"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN_LEN}
            maxLength={PASSWORD_MAX_LEN}
            disabled={pending}
          />
          <span className={css.hint}>
            {t("passwordHint", { min: PASSWORD_MIN_LEN })}
          </span>
        </label>

        <label className={css.field}>
          <span className={css.label}>{t("passwordConfirm")}</span>
          <PasswordInput
            name="passwordConfirm"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN_LEN}
            maxLength={PASSWORD_MAX_LEN}
            disabled={pending}
          />
        </label>

        <TermsConsentField
          disabled={pending}
          invalid={termsInvalid}
          describedBy="register-form-error"
          onChange={(checked) => {
            if (checked) setTermsMissing(false);
          }}
        />

        {emailInvalid || termsMissing || state.status === "error" ? (
          <p
            ref={alertRef}
            id="register-form-error"
            className={clsx(css.alert, css.alertError)}
            role="alert"
            tabIndex={-1}
          >
            {emailInvalid
              ? t("errors.invalidEmail")
              : termsMissing
                ? t("errors.termsRequired")
                : t(`errors.${state.status === "error" ? state.code : "invalidEmail"}`)}
          </p>
        ) : null}

        <button type="submit" className={css.submit} disabled={pending}>
          {pending
            ? t("submitting")
            : isTeacher
              ? t("submitTeacher")
              : t("submit")}
        </button>
      </form>
    </>
  );
}
