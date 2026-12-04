"use client";

import clsx from "clsx";
import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  claimWebAccountAction,
  type ClaimWebAccountActionState,
} from "@/modules/auth/actions";
import { PASSWORD_MAX_LEN, PASSWORD_MIN_LEN } from "@/modules/auth/validateRegistration";
import css from "./AccountCabinet.module.css";

const INITIAL: ClaimWebAccountActionState = { status: "idle" };

export function ClaimWebAccountPanel() {
  const t = useTranslations("AccountCabinet");
  const router = useRouter();
  const [state, formAction, pending] = useActionState(claimWebAccountAction, INITIAL);

  useEffect(() => {
    if (state.status === "ok") router.refresh();
  }, [router, state.status]);

  return (
    <section className={css.panel} aria-labelledby="account-claim-title">
      <div>
        <h2 id="account-claim-title" className={css.panelTitle}>
          {t("claimTitle")}
        </h2>
        <p className={css.panelLead}>{t("claimLead")}</p>
      </div>

      {state.status === "error" ? (
        <p className={clsx(css.alert, css.alertError)} role="alert">
          {t(`claimErrors.${state.code}`)}
        </p>
      ) : null}

      {state.status === "ok" ? (
        <p className={clsx(css.alert, css.alertSuccess)} role="status">
          {t("claimSaved")}
        </p>
      ) : null}

      <form className={css.form} action={formAction}>
        <label className={css.field}>
          <span className={css.label}>{t("claimEmail")}</span>
          <input
            className={css.input}
            type="email"
            name="email"
            autoComplete="email"
            spellCheck={false}
            required
            disabled={pending}
          />
        </label>
        <label className={css.field}>
          <span className={css.label}>{t("claimPassword")}</span>
          <input
            className={css.input}
            type="password"
            name="password"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN_LEN}
            maxLength={PASSWORD_MAX_LEN}
            disabled={pending}
          />
          <span className={css.hint}>{t("passwordHint", { min: PASSWORD_MIN_LEN })}</span>
        </label>
        <label className={css.field}>
          <span className={css.label}>{t("claimPasswordConfirm")}</span>
          <input
            className={css.input}
            type="password"
            name="passwordConfirm"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN_LEN}
            maxLength={PASSWORD_MAX_LEN}
            disabled={pending}
          />
        </label>
        <button type="submit" className={css.submit} disabled={pending}>
          {pending ? t("saving") : t("claimSubmit")}
        </button>
      </form>
    </section>
  );
}
