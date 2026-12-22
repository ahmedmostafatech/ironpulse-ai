"use client";

import { usePathname } from "next/navigation";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Accessibility, Dumbbell, LogOut, Sparkles, UserRound, Utensils } from "lucide-react";
import { createClient } from "@/lib/supabase/browser";
import { useApp } from "./AppProvider";
import { savePlanPhotos } from "@/lib/offline/plan-photos";

const photoStatus = {
  idle: "",
  caching: "بنحفظ صور تمارين خطتك…",
  ready: "صور تمارين خطتك جاهزة من غير نت.",
  empty: "مفيش صور متاحة لخطة نشطة دلوقتي.",
  partial: "في صور لسه متحفظتش. اتأكد من النت والمساحة وجرب تاني.",
  unavailable: "معرفناش نحفظ الصور. افتح الصفحة بالنت وجرب تاني.",
};

export function AccountMenu({ onOpenCoach }: { onOpenCoach: () => void }) {
  const { senior, userId, profile, profileReady, updateProfile, profileSyncState, t } = useApp();
  const pathname = usePathname();
  const [photos, setPhotos] = useState<keyof typeof photoStatus>("idle");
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

  async function downloadPhotos() {
    if (!userId || photos === "caching") return;
    setPhotos("caching");
    try { setPhotos(await savePlanPhotos(userId)); }
    catch { setPhotos("unavailable"); }
  }

  async function toggleSenior() {
    try { await updateProfile({ senior_mode: !senior }); setError(""); }
    catch { setError("معرفناش نحفظ اختيارك. جرب تاني."); }
  }
  async function signOut() {
    setSigningOut(true);
    setError("");
    try {
      const { error } = await createClient().auth.signOut();
      if (error) throw error;
      window.location.assign("/");
    } catch { setError("معرفناش نسجل خروجك. جرب تاني."); }
    finally { setSigningOut(false); }
  }

  return <div className="account-controls" ref={menu} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false);
    }}>
      <button type="button" className="utility account-button" ref={menuButton} aria-label="قائمة الحساب" aria-expanded={menuOpen} aria-controls="account-menu" onClick={() => setMenuOpen((open) => !open)}><UserRound size={22} aria-hidden="true" /></button>
      {menuOpen && <div id="account-menu" className="account-menu" role="region" aria-label="خيارات الحساب">
        {profile?.display_name && <p className="account-name" dir="auto">{profile.display_name}</p>}
        <button type="button" className="utility" onClick={() => { menuButton.current?.focus(); setMenuOpen(false); onOpenCoach(); }}><Sparkles size={17} aria-hidden="true" />اسأل الكابتن</button>
        <Link href="/exercises" prefetch={false} className="utility" onClick={() => setMenuOpen(false)}><Dumbbell size={17} aria-hidden="true" />مكتبة التمارين</Link>
        <Link href="/nutrition" prefetch={false} className="utility" onClick={() => setMenuOpen(false)}><Utensils size={17} aria-hidden="true" />{t("Food & nutrition", "الأكل والتغذية")}</Link>
        <button type="button" className="utility" disabled={!profileReady} onClick={() => void toggleSenior()} aria-pressed={senior}><Accessibility size={17} aria-hidden="true" />وضع كبار السن</button>
        <button type="button" className="utility" disabled={signingOut} onClick={() => void signOut()}><LogOut size={17} aria-hidden="true" />تسجيل الخروج</button>
        <div className="account-offline-status">
          <button type="button" className="utility" disabled={!profileReady} aria-disabled={photos === "caching"}
            onClick={() => void downloadPhotos()}>حفظ تمارين خطتي للأوفلاين</button>
          {photos !== "idle" && <p role="status">{photoStatus[photos]}</p>}
        </div>
        {(profileSyncState === "error" || profileSyncState === "offline") && <p className="account-note" role="status">اختياراتك محفوظة على الجهاز ده.</p>}
        {error && <p className="account-error" role="alert">{error}</p>}
      </div>}
    </div>;
}
