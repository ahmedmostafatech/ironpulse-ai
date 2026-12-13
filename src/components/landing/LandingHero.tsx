"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowUpRight, ShieldCheck, WifiOff, MoveUpRight } from "lucide-react";
import { useApp } from "@/components/app/AppProvider";
import { GoogleOAuthButton } from "@/components/auth/GoogleOAuthButton";
import { cn } from "@/lib/utils";
import { TrainingSpaces } from "./TrainingSpaces";
import "./landing.css";

const modes = [
  { en: "Train", ar: "تمرّن", image: "landing", altEn: "Strength equipment on the gym floor", altAr: "معدات القوة في صالة التدريب", titleEn: <>BUILD YOUR<br />NEXT LEVEL.</>, titleAr: <>قوّتك تبدأ<br />من هنا.</>, copyEn: "Your body. Your pace. A training plan that learns your limits and makes every rep count.", copyAr: "جسمك. إيقاعك. خطة تدريب تراعي حدودك وتعطي كل تكرار معنى." },
  { en: "Recover", ar: "تعافَ", image: "recovery", altEn: "Athlete practising mobility and recovery", altAr: "ممارسة المرونة والتعافي", titleEn: <>REST WITH<br />INTENTION.</>, titleAr: <>تعافَ اليوم.<br />تقدّم غداً.</>, copyEn: "Listen to your daily readiness. Make space for recovery, then come back stronger.", copyAr: "تابع استعدادك كل يوم. امنح التعافي وقته وعد إلى التدريب بطاقة أفضل." },
  { en: "Fuel", ar: "تغذَّ", image: "upper-body", altEn: "Athlete preparing for strength training", altAr: "رياضي يستعد لتدريب القوة", titleEn: <>FUEL YOUR<br />POTENTIAL.</>, titleAr: <>غذِّ طاقتك.<br />حقّق هدفك.</>, copyEn: "Bring protein, calories and hydration into one daily rhythm. Built around your goals.", copyAr: "اجمع البروتين والسعرات والماء في روتين يومي يدعم أهدافك." },
];

export function LandingHero() {
  const { t, language, userId } = useApp();
  const [mode, setMode] = useState(0);
  const current = modes[mode];
  return <main id="main-content" className="landing-page">
    <section className="editorial-hero" aria-labelledby="landing-title">
      <div className="hero-copy-panel">
        <div className="hero-kicker"><span className="hero-dot" /><span className="eyebrow">{t("THE SCIENCE OF SHOWING UP", "علم التدريب. قوة الاستمرار.")}</span></div>
        <div className="hero-switcher" role="group" aria-label={t("Explore your training space", "استكشف مساحتك التدريبية")}>
          {modes.map((item, index) => <button className={cn("hero-mode", mode === index && "active")} key={item.en} aria-pressed={mode === index} onClick={() => setMode(index)}><span className="mono">0{index + 1}</span>{t(item.en, item.ar)}</button>)}
        </div>
        <div className="hero-editorial-copy" aria-live="polite">
          <p className="hero-arabic" lang={language === "en" ? "ar" : "en"} dir={language === "en" ? "rtl" : "ltr"}>{language === "en" ? "كل تكرار، خطوة لقدّام." : "EVERY REP. A STEP FORWARD."}</p>
          <h1 id="landing-title">{language === "ar" ? current.titleAr : current.titleEn}</h1>
          <p className="hero-description">{t(current.copyEn, current.copyAr)}</p>
        </div>
        <div className="hero-signin">{userId ? <Link href="/dashboard" className="button button-primary">{t("Open your command center", "افتح مركز قيادتك")}<ArrowUpRight size={18} /></Link> : <GoogleOAuthButton />}
          <p className="hero-signin-note">{t("A smarter start. One account for every stage of life.", "بداية أذكى. حساب واحد لكل مرحلة من حياتك.")}</p>
        </div>
        <div className="hero-trust"><span><WifiOff size={15} aria-hidden="true" />{t("Ready when Wi-Fi isn't", "جاهز حتى دون إنترنت")}</span><span><ShieldCheck size={15} aria-hidden="true" />{t("Built around your body", "مصمم حول احتياجات جسمك")}</span></div>
      </div>
      <div className="hero-photo-panel">
        <img key={current.image} src={`/images/editorial/${current.image}.jpg`} alt={t(current.altEn, current.altAr)} fetchPriority="high" width="2200" height="2800" />
        <div className="photo-index">{t("IRONPULSE / KINETIC LAB", "آيرون بالس / كينيتيك لاب")}<bdi className="mono" dir="ltr">0{mode + 1} — 03</bdi></div>
        <div className="photo-caption"><span className="photo-caption-label mono">{t("BUILT FOR YOUR REAL LIFE", "تدريب يناسب حياتك")}</span><p>{t("More intention.", "هدف أوضح.")}<br /><strong>{t("Every session.", "كل جلسة.")}</strong></p><span className="photo-arrow"><MoveUpRight size={34} aria-hidden="true" /></span></div>
      </div>
    </section>
    <TrainingSpaces />
    <footer className="landing-footer"><span className="mono">01 / {t("YOUR NEXT CHAPTER STARTS HERE", "فصلك القادم يبدأ هنا")}</span><Link href="/demo">{t("Explore the interactive preview", "استكشف المعاينة التفاعلية")}<ArrowUpRight size={14} /></Link><span>{t("Train with purpose. Progress with care.", "تدرّب بهدف. وتقدّم بعناية.")}</span></footer>
  </main>;
}
