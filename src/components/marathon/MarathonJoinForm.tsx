"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { TermsConsentField } from "@/components/auth/TermsConsentField/TermsConsentField";
import { registerMarathonAction } from "@/modules/marathons/daily/actions";
import { isTermsConsentChecked } from "@/modules/auth/termsConsent";
import type { UtmParams } from "@/modules/marathons/daily/utm";
import { UtmFields } from "./UtmFields";
import css from "./marathon.module.css";

type MarathonJoinFormProps = {
  slug: string;
  utm: UtmParams;
  nameLabel: string;
  emailLabel: string;
  passwordLabel: string;
  passwordConfirmLabel: string;
  submitLabel: string;
};

export function MarathonJoinForm({
  slug,
  utm,
  nameLabel,
  emailLabel,
  passwordLabel,
  passwordConfirmLabel,
  submitLabel,
}: MarathonJoinFormProps) {
  const t = useTranslations("RegisterForm");
  const [termsMissing, setTermsMissing] = useState(false);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    const accepted = isTermsConsentChecked(new FormData(event.currentTarget).get("acceptTerms"));
    if (accepted) {
      setTermsMissing(false);
      return;
    }
    event.preventDefault();
    setTermsMissing(true);
    const box = event.currentTarget.elements.namedItem("acceptTerms");
    if (box instanceof HTMLInputElement) box.focus();
  }

  return (
    <form action={registerMarathonAction} className={css.form} onSubmit={onSubmit}>
      <input type="hidden" name="slug" value={slug} />
      <UtmFields utm={utm} />
      <label className={css.field}>
        <span>{nameLabel}</span>
        <input className={css.input} name="name" autoComplete="name" required minLength={2} maxLength={100} />
      </label>
      <label className={css.field}>
        <span>{emailLabel}</span>
        <input className={css.input} name="email" type="email" autoComplete="email" spellCheck={false} required />
      </label>
      <label className={css.field}>
        <span>{passwordLabel}</span>
        <input className={css.input} name="password" type="password" autoComplete="new-password" required minLength={8} />
      </label>
      <label className={css.field}>
        <span>{passwordConfirmLabel}</span>
        <input
          className={css.input}
          name="passwordConfirm"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
        />
      </label>
      <TermsConsentField
        invalid={termsMissing}
        describedBy="marathon-terms-error"
        onChange={(checked) => {
          if (checked) setTermsMissing(false);
        }}
      />
      {termsMissing ? (
        <p id="marathon-terms-error" className={css.alert} role="alert">
          {t("errors.termsRequired")}
        </p>
      ) : null}
      <button type="submit" className={css.button}>{submitLabel}</button>
    </form>
  );
}
