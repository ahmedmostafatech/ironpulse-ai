"use client";

import { useState } from "react";
import { useApp } from "@/components/app/AppProvider";
import { createClient } from "@/lib/supabase/browser";

export function GoogleOAuthButton({ next }: { next?: string }) {
  const { t } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function signIn() {
    setBusy(true); setError("");
    try {
      const callback = new URL("/auth/callback", window.location.origin);
      if (next?.startsWith("/") && !next.startsWith("//")) {
        const target = new URL(next, window.location.origin);
        if (target.origin === window.location.origin) callback.searchParams.set("next", target.pathname + target.search);
      }
      const { error } = await createClient().auth.signInWithOAuth({ provider: "google", options: { redirectTo: callback.toString() } });
      if (error) throw error;
    } catch (error) {
      console.error("[auth] Google sign-in could not start", error);
      setError(t("Google sign-in could not start. Check the connection and Supabase configuration, then try again.", "تعذر بدء تسجيل الدخول باستخدام Google. تحقق من الاتصال وإعدادات Supabase ثم حاول مجدداً."));
      setBusy(false);
    }
  }
  return <div className="google-oauth">
    <button type="button" className="button google-button" onClick={() => void signIn()} disabled={busy}>
      <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285f4" d="M21.8 12.2c0-.7-.1-1.4-.2-2.2H12v4.1h5.5a4.7 4.7 0 0 1-2 3.1v2.6h3.4c2-1.8 2.9-4.5 2.9-7.6Z"/><path fill="#34a853" d="M12 22c2.8 0 5.2-.9 6.9-2.5l-3.4-2.6c-.9.6-2.1.9-3.5.9-2.7 0-5-1.8-5.8-4.3H2.7v2.7A10.4 10.4 0 0 0 12 22Z"/><path fill="#fbbc05" d="M6.2 13.5a6.2 6.2 0 0 1 0-3.8V7H2.7a10.4 10.4 0 0 0 0 9.2l3.5-2.7Z"/><path fill="#ea4335" d="M12 5.4c1.5 0 2.8.5 3.8 1.5l2.9-2.8A10 10 0 0 0 12 1.5 10.4 10.4 0 0 0 2.7 7l3.5 2.7C7 7.2 9.3 5.4 12 5.4Z"/></svg>
      {busy ? t("Connecting to Google…", "جارٍ الاتصال بـ Google…") : t("Continue with Google", "المتابعة باستخدام Google")}
    </button>
    {error && <p className="oauth-error" role="alert">{error}</p>}
  </div>;
}
