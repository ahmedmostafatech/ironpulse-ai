"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Accessibility, Activity, LogOut, Sparkles, UserRound } from "lucide-react";
import { createClient } from "@/lib/supabase/browser";
import { useApp } from "./AppProvider";

type MediaState = "idle" | "caching" | "ready" | "partial" | "unavailable" | "storage_full";

function OfflineStatus() {
  const [state, setState] = useState<MediaState>("idle");
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    let disposed = false;
    const listener = (event: MessageEvent) => {
      const next = event.data?.state;
      if (event.data?.type === "EXERCISE_MEDIA_PROGRESS"
        && ["idle", "caching", "ready", "partial", "unavailable", "storage_full"].includes(next)) setState(next);
    };
    navigator.serviceWorker.addEventListener("message", listener);
    void navigator.serviceWorker.ready.then((registration) => {
      if (!disposed) (navigator.serviceWorker.controller ?? registration.active)?.postMessage({ type: "GET_EXERCISE_MEDIA_STATUS" });
    });
    return () => { disposed = true; navigator.serviceWorker.removeEventListener("message", listener); };
  }, []);

  if (state === "idle") return null;
  const text = state === "ready" ? "التمارين جاهزة دون اتصال."
    : state === "caching" ? "جارٍ تجهيز التمارين للاستخدام دون اتصال."
      : state === "storage_full" ? "أفرغ بعض المساحة لإكمال حفظ التمارين."
        : "اتصل بالإنترنت لإكمال حفظ التمارين.";
  return <div className="account-offline-status">
    <p role="status">{text}</p>
    {state !== "ready" && state !== "caching" && <button type="button" className="utility" onClick={() => {
      void navigator.serviceWorker.ready.then((registration) => {
        (navigator.serviceWorker.controller ?? registration.active)?.postMessage({ type: "CACHE_EXERCISE_MEDIA" });
      });
    }}>استكمال الحفظ</button>}
  </div>;
}

export function SiteHeader({ onOpenCoach }: { onOpenCoach: () => void }) {
  const { senior, userId, profile, updateProfile, profileSyncState } = useApp();
  const pathname = usePathname();
  const publicPage = pathname === "/" || pathname === "/login" || pathname === "/about";
  const [menuOpen, setMenuOpen] = useState(false);
  const [error, setError] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);

  useEffect(() => { setMenuOpen(false); setError(""); }, [pathname, userId]);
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
    return () => { document.removeEventListener("pointerdown", dismiss); document.removeEventListener("keydown", escape); };
  }, [menuOpen]);

  async function toggleSenior() {
    try { await updateProfile({ senior_mode: !senior }); setError(""); }
    catch { setError("تعذر حفظ تفضيلاتك. حاول مرة أخرى."); }
  }
  async function signOut() {
    setSigningOut(true);
    setError("");
    try {
      const { error } = await createClient().auth.signOut();
      if (error) throw error;
      window.location.assign("/");
    } catch { setError("تعذر تسجيل الخروج. حاول مجدداً."); }
    finally { setSigningOut(false); }
  }

  return <header className="site-header">
    <Link prefetch={false} href={userId ? "/dashboard" : "/"} className="wordmark" aria-label="آيرون بالس الرئيسية">
      <span className="brand-mark"><Activity size={22} aria-hidden="true" /></span><bdi lang="en" dir="ltr">IRONPULSE<span>AI</span></bdi>
    </Link>
    {!publicPage && userId ? <div className="account-controls" ref={menu} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false);
    }}>
      <button type="button" className="utility account-button" ref={menuButton} aria-label="قائمة الحساب" aria-expanded={menuOpen} aria-controls="account-menu" onClick={() => setMenuOpen((open) => !open)}><UserRound size={22} aria-hidden="true" /></button>
      {menuOpen && <div id="account-menu" className="account-menu" role="region" aria-label="خيارات الحساب">
        {profile?.display_name && <p className="account-name" dir="auto">{profile.display_name}</p>}
        <button type="button" className="utility" onClick={() => { menuButton.current?.focus(); setMenuOpen(false); onOpenCoach(); }}><Sparkles size={17} aria-hidden="true" />اسأل المدرب</button>
        <button type="button" className="utility" onClick={() => void toggleSenior()} aria-pressed={senior}><Accessibility size={17} aria-hidden="true" />وضع كبار السن</button>
        <button type="button" className="utility" disabled={signingOut} onClick={() => void signOut()}><LogOut size={17} aria-hidden="true" />تسجيل الخروج</button>
        <OfflineStatus />
        {(profileSyncState === "error" || profileSyncState === "offline") && <p className="account-note" role="status">تفضيلاتك محفوظة على هذا الجهاز.</p>}
        {error && <p className="account-error" role="alert">{error}</p>}
      </div>}
    </div> : <Link prefetch={false} className="button button-primary header-signin" href="/login">ابدأ الآن</Link>}
  </header>;
}
