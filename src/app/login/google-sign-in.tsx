"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/browser";

export function GoogleSignIn() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const searchParams = useSearchParams();

  async function signIn() {
    setBusy(true);
    setError(null);

    try {
      const supabase = createClient();
      const next = searchParams.get("next");
      const callback = new URL("/auth/callback", window.location.origin);
      if (next?.startsWith("/")) {
        const destination = new URL(next, window.location.origin);
        if (destination.origin === window.location.origin) {
          callback.searchParams.set("next", `${destination.pathname}${destination.search}${destination.hash}`);
        }
      }

      const { error: authError } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: callback.toString() },
      });

      if (authError) throw authError;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Google sign-in could not start. Check your Supabase settings.");
      setBusy(false);
    }
  }

  return (
    <div className="w-full">
      <button
        className="flex min-h-12 w-full items-center justify-center gap-3 rounded-xl bg-white px-4 font-semibold text-zinc-900 transition hover:bg-zinc-100 disabled:cursor-wait disabled:opacity-65"
        type="button"
        onClick={signIn}
        disabled={busy}
      >
        <span className="bg-[conic-gradient(from_-45deg,#4285f4_0_25%,#34a853_25%_50%,#fbbc05_50%_75%,#ea4335_75%)] bg-clip-text text-lg font-black text-transparent">G</span>
        {busy ? "Connecting to Google…" : "Continue with Google"}
      </button>
      {error && <p role="alert" className="mt-4 rounded-xl border border-red-300/15 bg-red-400/5 px-3 py-2 text-sm leading-6 text-red-200">{error}</p>}
    </div>
  );
}
