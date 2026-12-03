import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { UtmParams } from "@/modules/marathons/daily/utm";
import { marathonErrorText } from "./errors";
import { MarathonJoinForm } from "./MarathonJoinForm";
import css from "./marathon.module.css";

type MarathonJoinProps = {
  slug: string;
  title: string;
  utm: UtmParams;
  error?: string;
};

export async function MarathonJoin({ slug, title, utm, error }: MarathonJoinProps) {
  const t = await getTranslations("Marathon");
  const message = marathonErrorText(t, error);
  return (
    <div className={css.stack}>
      <p className={css.kicker}>{t("kicker")}</p>
      <h1 className={css.title}>{t("joinTitle")}</h1>
      <p className={css.lead}>{t("joinLead", { title })}</p>
      {/* TODO(marathon): Google sign-in is not in this repo. Add it next to
          this form when an OAuth provider exists; email registration stays. */}
      {message ? <p className={css.alert} role="alert">{message}</p> : null}
      <MarathonJoinForm
        slug={slug}
        utm={utm}
        nameLabel={t("name")}
        emailLabel={t("email")}
        passwordLabel={t("password")}
        passwordConfirmLabel={t("passwordConfirm")}
        submitLabel={t("join")}
      />
      <p className={css.meta}>
        <Link href={`/login?next=${encodeURIComponent(`/marathon/${slug}/map`)}`}>{t("haveAccount")}</Link>
      </p>
    </div>
  );
}
