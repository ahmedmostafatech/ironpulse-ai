"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { seedExerciseLibrary } from "@/lib/offline/db";
import { registerOnlineSync } from "@/lib/offline/sync";

export function PwaRegister() {
  const pathname = usePathname();
  useEffect(() => {
    const unregisterSync = registerOnlineSync();
    let disposed = false;
    void seedExerciseLibrary().catch((error: unknown) => {
      console.error("IronPulse exercise library could not be seeded", error);
    });

    if ("serviceWorker" in navigator) {
      void navigator.serviceWorker.register("/sw.js").then(async () => {
        const registration = await navigator.serviceWorker.ready;
        if (disposed) return;
        const cacheableAssets = performance.getEntriesByType("resource")
          .map((entry) => new URL(entry.name, window.location.origin))
          .filter((url) => url.origin === window.location.origin && url.pathname.startsWith("/_next/static/"))
          .map((url) => `${url.pathname}${url.search}`);
        (navigator.serviceWorker.controller ?? registration.active)?.postMessage({
          type: "CACHE_URLS",
          urls: cacheableAssets,
        });
      }).catch((error: unknown) => {
        console.error("IronPulse offline worker registration failed", error);
      });
    }

    return () => {
      disposed = true;
      unregisterSync();
    };
  }, []);

  // Only opening the library should start the full offline photo download.
  useEffect(() => {
    if (pathname !== "/exercises" || !("serviceWorker" in navigator)) return;
    let disposed = false;
    const prepareLibrary = async () => {
      const registration = await navigator.serviceWorker.ready;
      if (!disposed && navigator.onLine) registration.active?.postMessage({ type: "CACHE_EXERCISE_MEDIA" });
    };
    void prepareLibrary();
    window.addEventListener("online", prepareLibrary);
    return () => {
      disposed = true;
      window.removeEventListener("online", prepareLibrary);
    };
  }, [pathname]);

  return null;
}
