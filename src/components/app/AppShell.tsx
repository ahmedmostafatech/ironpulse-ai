"use client";

import Link from "next/link";
import { useState } from "react";
import { usePathname } from "next/navigation";
import { useApp } from "./AppProvider";
import { RagCoachDrawer } from "@/components/coach/RagCoachDrawer";
import { SiteHeader } from "./SiteHeader";
import { AccountMenu } from "./AccountMenu";

export function AppShell({ children }: { children: React.ReactNode }) {
  const { t, userId } = useApp();
  const pathname = usePathname();
  const publicPage = pathname === "/" || pathname === "/login" || pathname === "/about";
  const [coach, setCoach] = useState(false);
  return <>
    <a href="#main-content" className="skip-link">{t("Skip to content", "روح للمحتوى")}</a>
    <SiteHeader homeHref={userId ? "/dashboard" : "/"} homeLabel={t("IronPulse home", "آيرون بالس الرئيسية")} ctaLabel={t("Get started", "ابدأ الآن")} account={!publicPage && userId ? <AccountMenu key={userId} onOpenCoach={() => setCoach(true)} /> : undefined} />
    {children}
    <footer className="site-footer"><Link href="/about" prefetch={false}>{t("Sources and image credits", "المصادر وحقوق الصور")}</Link></footer>
    {userId && <RagCoachDrawer open={coach} onClose={() => setCoach(false)} />}
  </>;
}
