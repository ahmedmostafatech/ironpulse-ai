import type { ReactNode } from "react";
import Link from "next/link";
import { Activity } from "lucide-react";


export function SiteHeader({ account, homeHref = "/", ctaLabel = "ابدأ الآن", homeLabel = "آيرون بالس الرئيسية" }: {
  account?: ReactNode;
  homeHref?: string;
  ctaLabel?: string;
  homeLabel?: string;
}) {
  return <header className="site-header">
    <Link prefetch={false} href={homeHref} className="wordmark" aria-label={homeLabel}>
      <span className="brand-mark"><Activity size={22} aria-hidden="true" /></span><bdi lang="en" dir="ltr">IRONPULSE<span>AI</span></bdi>
    </Link>
    {account ?? <Link prefetch={false} className="button button-primary header-signin" href="/login">{ctaLabel}</Link>}
  </header>;
}
