"use client";

import { usePathname } from "next/navigation";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Accessibility, Dumbbell, LogOut, Sparkles, UserRound, Utensils } from "lucide-react";
import { createClient } from "@/lib/supabase/browser";
import { useApp } from "./AppProvider";
import { savePlanPhotos } from "@/lib/offline/plan-photos";
import { isLanguage } from "@/lib/app/display-preferences";

const photoStatus = {
  idle: ["", ""],
  caching: ["Saving your plan photos…", "بنحفظ صور تمارين خطتك…"],
  ready: ["Your plan photos are ready offline.", "صور تمارين خطتك جاهزة من غير نت."],
  empty: ["No photos are available for an active plan.", "مفيش صور متاحة لخطة نشطة دلوقتي."],
  partial: ["Some photos are not saved. Check your connection and storage, then retry.", "في صور لسه متحفظتش. اتأكد من النت والمساحة وجرب تاني."],
  unavailable: ["Photos could not be saved. Connect and try again.", "معرفناش نحفظ الصور. افتح الصفحة بالنت وجرب تاني."],
} as const;

export function AccountMenu({ onOpenCoach }: { onOpenCoach: () => void }) {
  const { senior, userId, profile, profileReady, updateProfile, profileSyncState, language, t } = useApp();
  const pathname = usePathname();
  const [photos, setPhotos] = useState<keyof typeof photoStatus>("idle");
  const [menuOpen, setMenuOpen] = useState(false);
  const [error, setError] = useState<"preference" | "signout" | null>(null);
  const [savingLanguage, setSavingLanguage] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);

  useEffect(() => { setMenuOpen(false); setError(null); }, [pathname, userId]);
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
    try { await updateProfile({ senior_mode: !senior }); setError(null); }
    catch { setError("preference"); }
  }
  async function changeLanguage(value: string) {
    if (!isLanguage(value) || savingLanguage) return;
    setSavingLanguage(true);
    try { await updateProfile({ language: value }); setError(null); }
    catch { setError("preference"); }
    finally { setSavingLanguage(false); }
  }
  async function signOut() {
    setSigningOut(true);
    setError(null);
    try {
      const { error } = await createClient().auth.signOut();
      if (error) throw error;
      window.location.assign("/");
    } catch { setError("signout"); }
    finally { setSigningOut(false); }
  }

  return <div className="account-controls" ref={menu} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false);
    }}>
      <button type="button" className="utility account-button" ref={menuButton} aria-label={t("Account menu", "قائمة الحساب")} aria-expanded={menuOpen} aria-controls="account-menu" onClick={() => setMenuOpen((open) => !open)}><UserRound size={22} aria-hidden="true" /></button>
      {menuOpen && <div id="account-menu" className="account-menu" role="region" aria-label={t("Account options", "خيارات الحساب")}>
        {profile?.display_name && <p className="account-name" dir="auto">{profile.display_name}</p>}
        <button type="button" className="utility" onClick={() => { menuButton.current?.focus(); setMenuOpen(false); onOpenCoach(); }}><Sparkles size={17} aria-hidden="true" />{t("Ask the coach", "اسأل الكابتن")}</button>
        <Link href="/exercises" prefetch={false} className="utility" onClick={() => setMenuOpen(false)}><Dumbbell size={17} aria-hidden="true" />{t("Exercise library", "مكتبة التمارين")}</Link>
        <Link href="/nutrition" prefetch={false} className="utility" onClick={() => setMenuOpen(false)}><Utensils size={17} aria-hidden="true" />{t("Food & nutrition", "الأكل والتغذية")}</Link>
        <label className="field-label">
          {t("Language", "اللغة")}
          <select className="field" aria-label={t("Language", "اللغة")} value={language} disabled={!profileReady || savingLanguage} onChange={(event) => void changeLanguage(event.target.value)}>
            <option value="ar" lang="ar">العربية</option>
            <option value="en" lang="en">English</option>
          </select>
        </label>
        <button type="button" className="utility" disabled={!profileReady} onClick={() => void toggleSenior()} aria-pressed={senior}><Accessibility size={17} aria-hidden="true" />{t("Senior Mode", "وضع كبار السن")}</button>
        <button type="button" className="utility" disabled={signingOut} onClick={() => void signOut()}><LogOut size={17} aria-hidden="true" />{t("Sign out", "تسجيل الخروج")}</button>
        <div className="account-offline-status">
          <button type="button" className="utility" disabled={!profileReady} aria-disabled={photos === "caching"}
            onClick={() => void downloadPhotos()}>{t("Save my plan photos offline", "حفظ تمارين خطتي للأوفلاين")}</button>
          {photos !== "idle" && <p role="status">{t(photoStatus[photos][0], photoStatus[photos][1])}</p>}
        </div>
        {(profileSyncState === "error" || profileSyncState === "offline") && <p className="account-note" role="status">{t("Your preferences are saved on this device.", "اختياراتك محفوظة على الجهاز ده.")}</p>}
        {error && <p className="account-error" role="alert">{error === "preference"
          ? t("Your preference could not be saved. Try again.", "معرفناش نحفظ اختيارك. جرب تاني.")
          : t("Sign-out failed. Try again.", "معرفناش نسجل خروجك. جرب تاني.")}</p>}
      </div>}
    </div>;
}
