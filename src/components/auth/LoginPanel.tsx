import Link from "next/link";
import { Activity, ArrowRight, LockKeyhole } from "lucide-react";
import { GoogleOAuthButton } from "./GoogleOAuthButton";
import "./login.css";

export function LoginPanel({ next, failed }: { next?: string; failed: boolean }) {
  return <main id="main-content" className="marketing-page login-page">
    <div className="login-container">
      <Link href="/" className="login-back"><ArrowRight size={16} aria-hidden="true" />رجوع للرئيسية</Link>
      <section className="login-card" aria-labelledby="login-title">
        <div className="login-brand" aria-label="آيرون بالس">
          <span className="login-brand-mark"><Activity size={26} aria-hidden="true" /></span>
          <bdi lang="en" dir="ltr">IRONPULSE <span>AI</span></bdi>
        </div>
        <h1 id="login-title">أهلا بيك</h1>
        <p className="login-description">سجل دخولك بحساب <bdi lang="en" dir="ltr">Google</bdi> عشان تحفظ خطتك وتابع تقدمك في الجيم.</p>
        {failed && <p role="alert" className="oauth-error">الدخول مكملش المرة دي. جرب تاني من نفس الزرار.</p>}
        <GoogleOAuthButton next={next} />
        <p className="login-privacy"><LockKeyhole size={14} aria-hidden="true" />بياناتك محفوظة لحسابك بس.</p>
      </section>
    </div>
  </main>;
}
