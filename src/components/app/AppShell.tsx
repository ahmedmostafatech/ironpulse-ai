"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Activity, Accessibility, LayoutGrid, Moon, Sun, Sparkles, Wifi, WifiOff, LogOut } from "lucide-react";
import { useApp } from "./AppProvider";
import { RagCoachDrawer } from "@/components/coach/RagCoachDrawer";
import { createClient } from "@/lib/supabase/browser";
import { cn } from "@/lib/utils";

export function AppShell({ children }: { children: React.ReactNode }) {
  const { t, language, senior, theme, userId, updateProfile, profileSyncState } = useApp();
  const pathname = usePathname();
  const [coach, setCoach] = useState(false);
  const [online, setOnline] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update(); window.addEventListener("online", update); window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);
  async function preference(patch: Parameters<typeof updateProfile>[0]) {
    try { await updateProfile(patch); setError(""); }
    catch { setError(t("Your preference could not be saved. Please try again.", "تعذر حفظ تفضيلاتك. حاول مرة أخرى.")); }
  }
  return <>
    <a href="#main-content" className="skip-link">{t("Skip to content", "انتقل إلى المحتوى")}</a>
    <header className="site-header">
      <Link prefetch={false} href={userId ? "/dashboard" : "/"} className="wordmark" aria-label={t("IronPulse AI home", "آيرون بالس الرئيسية")}>
        <span className="brand-mark"><Activity size={25} aria-hidden="true" /></span><bdi dir="ltr">IRONPULSE<span>AI</span></bdi>
      </Link>
      <nav className="site-nav" aria-label={t("Main navigation", "القائمة الرئيسية")}>
        {userId && <Link prefetch={false} className={cn("nav-link", pathname === "/dashboard" && "selected")} href="/dashboard" aria-current={pathname === "/dashboard" ? "page" : undefined}><LayoutGrid size={16} aria-hidden="true" />{t("Overview", "نظرة عامة")}</Link>}
        <span className="connection mono">{online ? <Wifi size={13} aria-hidden="true" /> : <WifiOff size={13} aria-hidden="true" />}{online ? t("CONNECTED", "متصل") : t("OFFLINE · LOCAL", "دون اتصال · محلي")}</span>
        <button className="utility" onClick={() => void preference({ language: language === "en" ? "ar" : "en" })} aria-label={t("Switch to Arabic", "التبديل إلى الإنجليزية")}><span lang={language === "en" ? "ar" : "en"}>{language === "en" ? "العربية" : "English"}</span></button>
        <button className="utility" onClick={() => void preference({ senior_mode: !senior })} aria-pressed={senior} aria-label={t("Senior mode", "وضع كبار السن")}><Accessibility size={17} aria-hidden="true" /><span className="utility-label">{t("Senior mode", "وضع كبار السن")}</span></button>
        <button className="utility" onClick={() => void preference({ theme: theme === "light" ? "dark" : "light" })} aria-label={theme === "light" ? t("Use dark theme", "تفعيل الوضع الداكن") : t("Use light theme", "تفعيل الوضع الفاتح")}>{theme === "light" ? <Moon size={17} /> : <Sun size={17} />}</button>
        {userId ? <><button className="utility coach-open" onClick={() => setCoach(true)}><Sparkles size={16} aria-hidden="true" />{t("Ask coach", "اسأل المدرب")}</button><button className="utility" aria-label={t("Sign out", "تسجيل الخروج")} onClick={() => { void createClient().auth.signOut().then(({ error }) => { if (error) setError(t("Could not sign out. Try again.", "تعذر تسجيل الخروج. حاول مجدداً.")); else window.location.assign("/"); }); }}><LogOut size={16} /></button></> : pathname !== "/login" && <Link prefetch={false} className="button button-primary header-signin" href="/login">{t("Get started", "ابدأ الآن")}</Link>}
      </nav>
    </header>
    {error && <p className="shell-error" role="alert">{error}</p>}
    {userId && (profileSyncState === "error" || profileSyncState === "offline") && <p className="shell-error" role="status">{profileSyncState === "offline" ? t("Profile changes are saved on this device and will sync when connected.", "تغييرات الملف محفوظة على هذا الجهاز وستتم مزامنتها عند الاتصال.") : t("Profile changes are saved on this device. Cloud sync is pending; check the profile migration and connection.", "تغييرات الملف محفوظة على هذا الجهاز. المزامنة السحابية معلقة؛ تحقق من الاتصال وإعدادات الملف.")}</p>}
    {children}
    <RagCoachDrawer open={coach} onClose={() => setCoach(false)} />
  </>;
}
