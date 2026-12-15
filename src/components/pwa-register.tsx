"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { registerOnlineSync } from "@/lib/offline/sync";

export function PwaRegister() {
  const pathname = usePathname();
  useEffect(() => registerOnlineSync(), []);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    let disposed = false;
    const prepareShell = () => {
      const path = pathname === "/exercises" || pathname === "/about" ? pathname : "/offline";
      // The first page can render lazy chunks before the worker takes control.
      // Include only scripts and styles already used by this page.
      const assets = performance.getEntriesByType("resource")
        .map(entry => new URL(entry.name))
        .filter(url => url.origin === location.origin && url.pathname.startsWith("/_next/static/")
          && /\.(js|css)$/.test(url.pathname))
        .map(url => url.pathname + url.search);
      navigator.serviceWorker.controller?.postMessage({ type: "CACHE_SHELL", path, assets });
    };
    navigator.serviceWorker.addEventListener("controllerchange", prepareShell);
    if (navigator.serviceWorker.controller) prepareShell();
    void navigator.serviceWorker.register("/sw.js").catch((error: unknown) => {
      if (!disposed) console.error("IronPulse offline worker registration failed", error);
    });
    return () => {
      disposed = true;
      navigator.serviceWorker.removeEventListener("controllerchange", prepareShell);
    };
  }, [pathname]);

  return null;
}
