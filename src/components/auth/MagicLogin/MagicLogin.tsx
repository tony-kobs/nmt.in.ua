import { getTranslations } from "next-intl/server";
import { consumeMagicLoginAction } from "@/modules/auth/actions";
import css from "../auth.module.css";

type MagicLoginProps = {
  token: string;
  nextPath: string;
  error?: string;
};

export async function MagicLogin({ token, nextPath, error }: MagicLoginProps) {
  const t = await getTranslations("MagicLogin");
  const message = error === "used"
    ? t("used")
    : error === "expired"
      ? t("expired")
      : error === "banned"
        ? t("banned")
        : error
          ? t("invalid")
          : null;

  return (
    <div className={css.card}>
      <div>
        <h1 className={css.title}>{t("title")}</h1>
        <p className={css.lead}>{token ? t("lead") : t("missing")}</p>
      </div>
      {message ? <p className={`${css.alert} ${css.alertError}`} role="alert">{message}</p> : null}
      {token ? (
        <form className={css.form} action={consumeMagicLoginAction}>
          <input type="hidden" name="token" value={token} />
          <input type="hidden" name="next" value={nextPath} />
          <button type="submit" className={css.submit}>{t("submit")}</button>
        </form>
      ) : null}
    </div>
  );
}
