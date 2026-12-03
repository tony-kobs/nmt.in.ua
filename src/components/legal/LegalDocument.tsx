import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { DiagnosticShell } from "@/components/diagnostic/DiagnosticShell";
import css from "./LegalDocument.module.css";

type LegalKind = "rules" | "privacy";

const RULE_SECTIONS = ["account", "study", "conduct", "changes"] as const;
const PRIVACY_SECTIONS = ["data", "purpose", "sharing", "retention"] as const;

export async function LegalDocument({ kind }: { kind: LegalKind }) {
  const t = await getTranslations(`Legal.${kind}`);
  const common = await getTranslations("Legal");
  const other = kind === "rules" ? "privacy" : "rules";
  const otherText = await getTranslations(`Legal.${other}`);
  const sections = kind === "rules" ? RULE_SECTIONS : PRIVACY_SECTIONS;

  return (
    <DiagnosticShell>
      <article className={css.article} aria-labelledby="legal-title">
        <h1 id="legal-title" className={css.title}>
          {t("title")}
        </h1>
        <p className={css.lead}>{t("lead")}</p>
        <p className={css.updated}>{t("updated")}</p>
        {sections.map((section) => (
          <section key={section} className={css.section}>
            <h2 className={css.heading}>{t(`sections.${section}.title`)}</h2>
            <p className={css.body}>{t(`sections.${section}.body`)}</p>
          </section>
        ))}
        <p className={css.also}>
          <span>{common("also")}</span>
          <Link href={kind === "rules" ? "/privacy" : "/rules"}>{otherText("title")}</Link>
        </p>
      </article>
    </DiagnosticShell>
  );
}
