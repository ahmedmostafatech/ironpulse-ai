"use client";

import { lazy, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { SiteHeader } from "./SiteHeader";
import { PublicFooter } from "./PublicFooter";

// Keep the account code off public pages. React.lazy avoids Next's extra
// script preloads without the per-request CSP nonce.
const AppProvider = lazy(() => import("./AppProvider").then(({ AppProvider }) => ({ default: AppProvider })));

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
  return <AppProvider>{children}</AppProvider>;
}
