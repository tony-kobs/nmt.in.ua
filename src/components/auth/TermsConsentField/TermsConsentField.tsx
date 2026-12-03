"use client";

import { useTranslations } from "next-intl";
import css from "./TermsConsentField.module.css";

type TermsConsentFieldProps = {
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  onChange?: (checked: boolean) => void;
};

export function TermsConsentField({
  disabled = false,
  invalid = false,
  describedBy,
  onChange,
}: TermsConsentFieldProps) {
  const t = useTranslations("RegisterForm");

  return (
    <label className={css.consent}>
      <span className={css.box}>
        <input
          type="checkbox"
          name="acceptTerms"
          value="1"
          disabled={disabled}
          aria-required="true"
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? describedBy : undefined}
          onChange={(event) => onChange?.(event.currentTarget.checked)}
        />
      </span>
      <span>
        {t.rich("termsConsent", {
          rules: (chunks) => (
            <a href="/rules" target="_blank" rel="noopener noreferrer">
              {chunks}
            </a>
          ),
          privacy: (chunks) => (
            <a href="/privacy" target="_blank" rel="noopener noreferrer">
              {chunks}
            </a>
          ),
        })}
      </span>
    </label>
  );
}
