"use client";

import Link from "next/link";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import { useApp } from "@/components/app/AppProvider";
import { GoogleOAuthButton } from "./GoogleOAuthButton";
import "@/components/landing/landing.css";

export function LoginPanel({ next, failed }: { next?: string; failed: boolean }) {
  const { t } = useApp();
  return <main id="main-content" className="app-page" style={{ minHeight: "75svh", display: "grid", placeItems: "center" }}>
    <section className="panel" style={{ width: "min(100%,460px)", padding: "32px" }}>
      <Link href="/" className="button button-secondary"><ArrowLeft size={15} />{t("Back to IronPulse", "العودة إلى آيرون بالس")}</Link>
      <p className="eyebrow" lang="en" dir="ltr" style={{ marginTop: 30 }}>IRONPULSE / KINETIC LAB</p>
      <h1 className="page-heading" style={{ fontSize: "2rem" }}>{t("Your training, in sync.", "تدريبك، بخطوات متناسقة.")}</h1>
      <p className="muted" style={{ lineHeight: 1.9, fontSize: ".86rem" }}>{t("Sign in to build your plan and back up your progress. Your gym session stays available offline after its first visit.", "سجّل الدخول لإنشاء خطتك وحفظ تقدمك. تبقى جلستك متاحة دون اتصال بعد زيارتها الأولى.")}</p>
      {failed && <p role="alert" className="oauth-error">{t("Google sign-in could not be completed. Please try again.", "تعذر إكمال تسجيل الدخول باستخدام Google. حاول مجدداً.")}</p>}
      <GoogleOAuthButton next={next} />
      <p className="muted" style={{ display: "flex", alignItems: "center", gap: 7, fontSize: ".7rem", marginTop: 25 }}><ShieldCheck size={16} />{t("Your health data belongs to you.", "بياناتك الصحية ملكك.")}</p>
    </section>
  </main>;
}
