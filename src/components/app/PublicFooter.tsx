import Link from "next/link";

export function PublicFooter() {
  return <footer className="site-footer public-footer">
    <small>© 2026 <bdi lang="en" dir="ltr">IronPulse AI</bdi></small>
    <Link href="/about">حقوق الصور</Link>
  </footer>;
}
