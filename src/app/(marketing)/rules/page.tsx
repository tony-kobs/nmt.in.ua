import { getTranslations } from "next-intl/server";
import { LegalDocument } from "@/components/legal/LegalDocument";
import { createPageMetadata } from "@/constants/seo";

export async function generateMetadata() {
  const t = await getTranslations("Metadata.rules");
  return createPageMetadata({
    title: t("title"),
    description: t("description"),
    path: "/rules",
  });
}

export default function RulesPage() {
  return <LegalDocument kind="rules" />;
}
