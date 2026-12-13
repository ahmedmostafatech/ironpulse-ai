"use client";

import { useEffect } from "react";
import { seedExerciseLibrary } from "@/lib/offline/db";
import { registerOnlineSync } from "@/lib/offline/sync";

export function PwaRegister() {
  useEffect(() => {
    const unregisterSync = registerOnlineSync();
    let registration: ServiceWorkerRegistration | undefined;
    let disposed = false;
    const warmMedia = () => {
      if (disposed) return;
      (navigator.serviceWorker.controller ?? registration?.active)?.postMessage({ type: "CACHE_EXERCISE_MEDIA" });
    };
    void seedExerciseLibrary().catch((error: unknown) => {
      console.error("IronPulse exercise library could not be seeded", error);
    });

    if ("serviceWorker" in navigator) {
      void navigator.serviceWorker.register("/sw.js").then(async (workerRegistration) => {
        registration = workerRegistration;
        await navigator.serviceWorker.ready;
        if (disposed) return;
        const cacheableAssets = performance.getEntriesByType("resource")
          .map((entry) => new URL(entry.name, window.location.origin))
          .filter((url) => url.origin === window.location.origin && url.pathname.startsWith("/_next/static/"))
          .map((url) => `${url.pathname}${url.search}`);
        (navigator.serviceWorker.controller ?? registration.active)?.postMessage({
          type: "CACHE_URLS",
          urls: cacheableAssets,
        });
        warmMedia();
      }).catch((error: unknown) => {
        console.error("IronPulse offline worker registration failed", error);
      });
      navigator.serviceWorker.addEventListener("controllerchange", warmMedia);
      window.addEventListener("online", warmMedia);
    }

    return () => {
      disposed = true;
      unregisterSync();
      if ("serviceWorker" in navigator) navigator.serviceWorker.removeEventListener("controllerchange", warmMedia);
      window.removeEventListener("online", warmMedia);
    };
  }, []);

  return null;
}
