import type { ReactNode } from "react";
import Link from "next/link";
import { Activity } from "lucide-react";


export function SiteHeader({ account, homeHref = "/", ctaLabel = "ابدأ الآن" }: {
  account?: ReactNode;
  homeHref?: string;
  ctaLabel?: string;
}) {
  return <header className="site-header">
    <Link prefetch={false} href={homeHref} className="wordmark" aria-label="آيرون بالس الرئيسية">
      <span className="brand-mark"><Activity size={22} aria-hidden="true" /></span><bdi lang="en" dir="ltr">IRONPULSE<span>AI</span></bdi>
    </Link>
    {account ?? <Link prefetch={false} className="button button-primary header-signin" href="/login">{ctaLabel}</Link>}
  </header>;
}
