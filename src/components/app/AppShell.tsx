"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Activity, Accessibility, Moon, Sun, Sparkles, Wifi, WifiOff, LogOut, UserRound } from "lucide-react";
import { useApp } from "./AppProvider";
import { RagCoachDrawer } from "@/components/coach/RagCoachDrawer";
import { createClient } from "@/lib/supabase/browser";

export function AppShell({ children }: { children: React.ReactNode }) {
  const { t, senior, theme, userId, profile, updateProfile, profileSyncState } = useApp();
  const pathname = usePathname();
  const [coach, setCoach] = useState(false);
  const [online, setOnline] = useState(true);
  const [error, setError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update(); window.addEventListener("online", update); window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);
  useEffect(() => { setMenuOpen(false); }, [pathname, userId]);
  useEffect(() => {
    if (!menuOpen) return;
    menu.current?.querySelector<HTMLButtonElement>(".account-menu button")?.focus();
    const dismiss = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setMenuOpen(false); menuButton.current?.focus(); }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [menuOpen]);
  async function preference(patch: Parameters<typeof updateProfile>[0]) {
    try { await updateProfile(patch); setError(""); }
    catch { setError(t("Your preference could not be saved. Please try again.", "تعذر حفظ تفضيلاتك. حاول مرة أخرى.")); }
  }
  async function signOut() {
    setSigningOut(true);
    setError("");
    try {
      const { error } = await createClient().auth.signOut();
      if (error) throw error;
      window.location.assign("/");
    } catch {
      setError(t("Could not sign out. Try again.", "تعذر تسجيل الخروج. حاول مجدداً."));
    } finally { setSigningOut(false); }
  }
  return <>
    <a href="#main-content" className="skip-link">{t("Skip to content", "انتقل إلى المحتوى")}</a>
    <header className="site-header">
      <Link prefetch={false} href={userId ? "/dashboard" : "/"} className="wordmark" aria-label={t("IronPulse AI home", "آيرون بالس الرئيسية")}>
        <span className="brand-mark"><Activity size={25} aria-hidden="true" /></span><bdi lang="en" dir="ltr">IRONPULSE<span>AI</span></bdi>
      </Link>
      {userId ? <div className="account-controls" ref={menu} onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false);
      }}>
        <button type="button" className="utility account-button" ref={menuButton} aria-label="قائمة الحساب" aria-expanded={menuOpen} aria-controls="account-menu" onClick={() => setMenuOpen((open) => !open)}><UserRound size={22} aria-hidden="true" /></button>
        {menuOpen && <div id="account-menu" className="account-menu" role="region" aria-label="خيارات الحساب">
          {profile?.display_name && <p className="account-name" dir="auto">{profile.display_name}</p>}
          <span className="account-connection">{online ? <Wifi size={14} aria-hidden="true" /> : <WifiOff size={14} aria-hidden="true" />}{online ? "متصل" : "دون اتصال · محلي"}</span>
          <button type="button" className="utility" onClick={() => { menuButton.current?.focus(); setMenuOpen(false); setCoach(true); }}><Sparkles size={17} aria-hidden="true" />اسأل المدرب</button>
          <button type="button" className="utility" onClick={() => void preference({ senior_mode: !senior })} aria-pressed={senior}><Accessibility size={17} aria-hidden="true" />وضع كبار السن</button>
          <button type="button" className="utility" onClick={() => void preference({ theme: theme === "light" ? "dark" : "light" })}>{theme === "light" ? <Moon size={17} aria-hidden="true" /> : <Sun size={17} aria-hidden="true" />}{theme === "light" ? "تفعيل الوضع الداكن" : "تفعيل الوضع الفاتح"}</button>
          <button type="button" className="utility" disabled={signingOut} onClick={() => void signOut()}><LogOut size={17} aria-hidden="true" />تسجيل الخروج</button>
        </div>}
      </div> : <div className="site-nav">
        <button type="button" className="utility" aria-label={theme === "dark" ? "تفعيل الوضع الفاتح" : "تفعيل الوضع الداكن"} onClick={() => void preference({ theme: theme === "dark" ? "light" : "dark" })}>{theme === "dark" ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}<span className="utility-label">{theme === "dark" ? "الوضع الفاتح" : "الوضع الداكن"}</span></button>
        {pathname !== "/login" && <Link prefetch={false} className="button button-primary header-signin" href="/login">{t("Get started", "ابدأ الآن")}</Link>}
      </div>}
    </header>
    {error && <p className="shell-error" role="alert">{error}</p>}
    {userId && (profileSyncState === "error" || profileSyncState === "offline") && <p className="shell-error" role="status">{profileSyncState === "offline" ? t("Profile changes are saved on this device and will sync when connected.", "تغييرات الملف محفوظة على هذا الجهاز وستتم مزامنتها عند الاتصال.") : t("Profile changes are saved on this device. Cloud sync is pending; check the profile migration and connection.", "تغييرات الملف محفوظة على هذا الجهاز. المزامنة السحابية معلقة؛ تحقق من الاتصال وإعدادات الملف.")}</p>}
    {children}
    <RagCoachDrawer open={coach} onClose={() => setCoach(false)} />
  </>;
}
