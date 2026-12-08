import { getTranslations } from "next-intl/server";
import { LegalDocument } from "@/components/legal/LegalDocument";
import { createPageMetadata } from "@/constants/seo";

export async function generateMetadata() {
  const t = await getTranslations("Metadata.privacy");
  return createPageMetadata({
    title: t("title"),
    description: t("description"),
    path: "/privacy",
  });
}

export default function PrivacyPage() {
  return <LegalDocument kind="privacy" />;
}
