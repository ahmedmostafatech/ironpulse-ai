"use client";

import { useEffect } from "react";
import { seedExerciseLibrary } from "@/lib/offline/db";
import { registerOnlineSync } from "@/lib/offline/sync";

export function PwaRegister() {
  useEffect(() => {
    const unregisterSync = registerOnlineSync();
    void seedExerciseLibrary().catch((error: unknown) => {
      console.error("IronPulse exercise library could not be seeded", error);
    });

    if ("serviceWorker" in navigator) {
      void navigator.serviceWorker.register("/sw.js").then(async (registration) => {
        await navigator.serviceWorker.ready;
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

    return unregisterSync;
  }, []);

  return null;
}
