import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { FeedbackEntry } from "@/components/feedback/FeedbackDialog";
import { SITE_NAME } from "@/constants/seo";
import { readDeployRevision } from "@/lib/readDeployRevision";
import { BrandMark } from "@/components/brand/BrandMark";
import { BrandWord } from "@/components/brand/BrandWord";
import css from "../landing.module.css";

const FOOTER_LINKS = [
  { key: "features", href: "#features" },
  { key: "steps", href: "#steps" },
  { key: "teachers", href: "#teachers" },
  { key: "faq", href: "#faq" },
  { key: "topics", href: "/nmt/temy" },
  { key: "rules", href: "/rules" },
  { key: "privacy", href: "/privacy" },
] as const;

function footerHref(href: string, cabinet: boolean): string {
  if (href.startsWith("/")) return href;
  return cabinet ? `/welcome${href}` : href;
}

export async function LandingFooter({
  variant = "landing",
}: {
  /** Cabinet keeps the same footer and points section links at the welcome page. */
  variant?: "landing" | "cabinet";
}) {
  const t = await getTranslations("WelcomeLanding");
  const nav = await getTranslations("WelcomeLanding.nav");
  const cabinet = variant === "cabinet";
  const { version } = await readDeployRevision();

  return (
    <footer className={css.footer}>
      <div className={css.container}>
        <div className={css.footerInner}>
          <div className={css.footerBrand}>
            <p className={css.brand} translate="no">
              <span className={css.brandGlyph} aria-hidden>
                <BrandMark />
              </span>
              <span className={css.brandName}>
                <BrandWord />
              </span>
            </p>
            <p className={css.footerTagline}>{t("footer.tagline")}</p>
          </div>

          <nav className={css.footerNav} aria-label={nav("sectionsAria")}>
            {FOOTER_LINKS.map((item) => {
              const href = footerHref(item.href, cabinet);
              return item.href.startsWith("/") ? (
                <Link key={item.key} href={href} className={css.footerLink}>
                  {nav(item.key)}
                </Link>
              ) : (
                <a key={item.key} href={href} className={css.footerLink}>
                  {nav(item.key)}
                </a>
              );
            })}
            {cabinet ? null : (
              <>
                <Link href="/login" className={css.footerLink}>
                  {nav("login")}
                </Link>
                <Link href="/register" className={css.footerLink}>
                  {nav("register")}
                </Link>
              </>
            )}
            <FeedbackEntry
              source="footer"
              isGuest={!cabinet}
              triggerClassName={css.footerLink}
            />
          </nav>
        </div>

        <div className={css.footerBottom}>
          <p>
            © {new Date().getFullYear()} {SITE_NAME}
          </p>
          <p>{t("footer.practice")}</p>
          <p>{t("footer.rights")}</p>
          {version ? (
            <p className={css.footerVersion} translate="no">
              {version}
            </p>
          ) : null}
        </div>
      </div>
    </footer>
  );
}
