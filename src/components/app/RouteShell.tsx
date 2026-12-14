"use client";

import type { ReactNode } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { SiteHeader } from "./SiteHeader";
import { PublicFooter } from "./PublicFooter";

const AppProvider = dynamic(() => import("./AppProvider").then((module) => module.AppProvider));
const PwaRegister = dynamic(() => import("@/components/pwa-register").then((module) => module.PwaRegister));

export function RouteShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (pathname === "/" || pathname === "/login") {
    return <div className="marketing-shell">
      <a href="#main-content" className="skip-link">روح للمحتوى</a>
      <SiteHeader ctaLabel="ابدأ دلوقتي" />
      {children}
      <PublicFooter />
    </div>;
  }
  return <AppProvider>{children}<PwaRegister /></AppProvider>;
}
