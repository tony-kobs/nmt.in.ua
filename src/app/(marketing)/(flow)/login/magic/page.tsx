import { getTranslations } from "next-intl/server";
import { AuthShell } from "@/components/auth/AuthShell";
import { MagicLogin } from "@/components/auth/MagicLogin/MagicLogin";
import { createPageMetadata } from "@/constants/seo";
import { safeInternalPath } from "@/lib/safeInternalPath";

export async function generateMetadata() {
  const t = await getTranslations("MagicLogin");
  return createPageMetadata({
    title: t("title"),
    description: t("description"),
    path: "/login/magic",
    noIndex: true,
  });
}

type PageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function one(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

export default async function MagicLoginPage({ searchParams }: PageProps) {
  const query = await searchParams;
  const token = one(query.token);
  const nextPath = safeInternalPath(one(query.next));
  return (
    <AuthShell showLanguageSwitcher>
      <MagicLogin token={token} nextPath={nextPath} error={one(query.error)} />
    </AuthShell>
  );
}
