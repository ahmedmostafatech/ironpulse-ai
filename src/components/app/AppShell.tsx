"use client";

import Link from "next/link";
import { useState } from "react";
import { useApp } from "./AppProvider";
import { RagCoachDrawer } from "@/components/coach/RagCoachDrawer";
import { SiteHeader } from "./SiteHeader";

export function AppShell({ children }: { children: React.ReactNode }) {
  const { t } = useApp();
  const [coach, setCoach] = useState(false);
  return <>
    <a href="#main-content" className="skip-link">{t("Skip to content", "انتقل إلى المحتوى")}</a>
    <SiteHeader onOpenCoach={() => setCoach(true)} />
    {children}
    <footer className="site-footer"><Link href="/about">{t("Sources and image credits", "المصادر وحقوق الصور")}</Link></footer>
    <RagCoachDrawer open={coach} onClose={() => setCoach(false)} />
  </>;
}
