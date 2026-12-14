const SHELL_CACHE = "ironpulse-shell-v9";
const MEDIA_PREFIX = "ironpulse-media-";
const PUBLIC_PAGES = new Set(["/", "/about", "/exercises", "/offline"]);
const SHELL_ASSETS = new Set(["/manifest.json", "/icon.svg"]);
const STATUS_KEY = "/__ironpulse_media_status.json";
const MANIFEST_PATH = "/exercises/manifest.json";
let warming;
let activeMediaCache;
let mediaStatus = { type: "EXERCISE_MEDIA_PROGRESS", state: "idle", cached: 0, total: 0, failed: 0 };

async function broadcast(status) {
  mediaStatus = { ...mediaStatus, ...status };
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  clients.forEach((client) => client.postMessage(mediaStatus));
}

async function saveStatus() {
  const cache = await caches.open(SHELL_CACHE);
  await cache.put(STATUS_KEY, new Response(JSON.stringify(mediaStatus), {
    headers: { "Content-Type": "application/json" },
  }));
}

async function restoreStatus() {
  if (mediaStatus.state !== "idle") return;
  const response = await (await caches.open(SHELL_CACHE)).match(STATUS_KEY);
  if (!response) return;
  mediaStatus = await response.json();
  // A stopped worker cannot still be downloading the library.
  if (mediaStatus.state === "caching" && !warming) mediaStatus.state = "partial";
  if (mediaStatus.version) activeMediaCache = MEDIA_PREFIX + mediaStatus.version.replace(/[^a-zA-Z0-9_.-]/g, "_");
}

function publicAsset(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value, self.location.origin);
    if (url.origin !== self.location.origin || url.search || url.hash) return null;
    return /^\/exercises\/.+\.jpe?g$/i.test(url.pathname) || /^\/images\/.+\.(?:jpe?g|png|webp|avif|svg)$/i.test(url.pathname)
      ? url.pathname : null;
  } catch { return null; }
}

function mediaRevision(library, editorial) {
  const content = JSON.stringify(editorial);
  let hash = 2166136261;
  for (let index = 0; index < content.length; index += 1) {
    hash = Math.imul(hash ^ content.charCodeAt(index), 16777619);
  }
  return `${library.version}-${(hash >>> 0).toString(16)}`;
}

async function manifest(path) {
  const response = await fetch(path, { credentials: "omit", signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error("Manifest unavailable");
  return response.json();
}

async function download(path, cache) {
  if (await cache.match(path)) return;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(path, { credentials: "omit", signal: AbortSignal.timeout(25_000) });
      if (!response.ok) throw new Error("Image unavailable");
      const type = response.headers.get("content-type") || "";
      if (!type.startsWith("image/")) throw new Error("Unexpected media response");
      await cache.put(path, response);
      return;
    } catch (error) {
      if (error?.name === "QuotaExceededError" || attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
}

// Six bounded workers cache actual image bytes and resume existing cache entries.
async function cacheExerciseMedia() {
  if (warming) return warming;
  warming = (async () => {
    try {
      await restoreStatus();
      if (mediaStatus.state === "ready" && (await caches.keys()).includes(activeMediaCache)) return;
      const [library, editorial] = await Promise.all([manifest(MANIFEST_PATH), manifest("/images/editorial/manifest.json")]);
      if (typeof library.version !== "string" || !Array.isArray(library.images)) throw new Error("Invalid exercise manifest");
      if (library.images.some((image) => !publicAsset(image))) throw new Error("Exercise manifest contains an invalid local path");
      if (Number.isInteger(library.image_count) && library.image_count !== library.images.length) throw new Error("Exercise image count mismatch");
      const editorialAssets = editorial.assets ?? editorial.images ?? [];
      const paths = [...new Set([
        ...library.images,
        ...editorialAssets.map((entry) => typeof entry === "string" ? entry : entry.local_path ?? entry.path ?? entry.url),
      ].map(publicAsset).filter(Boolean))];
      const version = mediaRevision(library, editorial);
      const cacheName = MEDIA_PREFIX + version.replace(/[^a-zA-Z0-9_.-]/g, "_");
      activeMediaCache = cacheName;
      const cache = await caches.open(cacheName);
      let cursor = 0;
      let cached = 0;
      let failed = 0;
      let quotaExceeded = false;
      await broadcast({ state: "caching", cached, total: paths.length, failed, version });
      const worker = async () => {
        while (cursor < paths.length && !quotaExceeded) {
          const path = paths[cursor++];
          try {
            await download(path, cache);
            cached += 1;
          } catch (error) {
            failed += 1;
            if (error?.name === "QuotaExceededError") quotaExceeded = true;
          }
          if ((cached + failed) % 20 === 0) {
            await broadcast({ cached, failed });
            if ((cached + failed) % 100 === 0) await saveStatus();
          }
        }
      };
      await Promise.all(Array.from({ length: 6 }, worker));
      const ready = cached === paths.length;
      await broadcast({ state: ready ? "ready" : quotaExceeded ? "storage_full" : "partial", cached, total: paths.length, failed });
      await saveStatus();
      if (ready) {
        // Keep the previous complete cache until the new revision is fully present.
        const keys = await caches.keys();
        await Promise.all(keys.filter((key) => key.startsWith(MEDIA_PREFIX) && key !== cacheName).map((key) => caches.delete(key)));
      }
    } catch {
      await broadcast({ state: "unavailable" });
    }
  })().finally(() => { warming = undefined; });
  return warming;
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    // Fetch anonymous shells only. The browser requests the app manifest itself.
    const assets = new Set(["/icon.svg"]);
    await Promise.all([...PUBLIC_PAGES].map(async (path) => {
      try {
        const response = await fetch(path, { credentials: "omit" });
        if (!response.ok || response.redirected) return;
        const html = await response.clone().text();
        for (const match of html.matchAll(/(?:src|href)="(\/_next\/static\/[^"?#]+(?:\?[^"#]*)?)"/g)) {
          assets.add(match[1].replace(/&amp;/g, "&"));
        }
        await cache.put(path, response);
      } catch { /* Optional pages may be unavailable during deployment. */ }
    }));
    await cacheStaticAssets(cache, assets);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith("ironpulse-fonts-")
      || (key.startsWith("ironpulse-shell-") && key !== SHELL_CACHE)).map((key) => caches.delete(key)));
    await restoreStatus();
    await self.clients.claim();
    await broadcast({});
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  // Do not call respondWith or waitUntil for Supabase, APIs or Next data requests.
  if (url.origin !== self.location.origin || url.pathname === "/api" || url.pathname.startsWith("/api/")
    || url.searchParams.has("_rsc") || request.headers?.has("RSC") || request.headers?.has("Authorization")) return;
  if (request.mode === "navigate") {
    if (url.pathname === "/dashboard" || url.pathname.startsWith("/workout/")) {
      // The cached offline route contains only the generic client shell. User data
      // is read from owner-scoped IndexedDB after the local auth session loads.
      event.respondWith(fetch(request).catch(async () => {
        const target = new URL("/offline", self.location.origin);
        if (url.pathname.startsWith("/workout/")) target.searchParams.set("session", decodeURIComponent(url.pathname.slice(9)));
        return Response.redirect(target.toString(), 302);
      }));
      return;
    }
    if (!PUBLIC_PAGES.has(url.pathname)) return;
    event.respondWith(fetch(request).catch(async () =>
      (await caches.match(url.pathname)) ?? new Response("افتح التطبيق مرة وانت متصل بالنت.", {
        status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" },
      })));
    return;
  }
  const image = publicAsset(url.href);
  if (!image && !SHELL_ASSETS.has(url.pathname) && !url.pathname.startsWith("/_next/static/")) return;
  event.respondWith(cachedAsset(request, image));
});

async function cachedAsset(request, image) {
  let cache;
  try {
    if (image) await restoreStatus();
    cache = await caches.open(image && activeMediaCache ? activeMediaCache : SHELL_CACHE);
    const hit = await cache.match(request);
    if (hit) return hit;
  } catch { /* Storage may be disabled. The network still works. */ }
  const response = await fetch(request);
  if (cache && response.ok && !response.redirected && (!image || response.headers.get("content-type")?.startsWith("image/"))) {
    try { await cache.put(request, response.clone()); } catch { /* Quota errors must not break a successful response. */ }
  }
  return response;
}

async function cacheStaticAssets(cache, urls) {
  await Promise.all([...new Set(urls)].map(async (path) => {
    try { if (!(await cache.match(path))) await cache.add(path); } catch { /* Retry next visit. */ }
  }));
}

self.addEventListener("message", (event) => {
  if (event.data?.type === "CACHE_EXERCISE_MEDIA") {
    event.waitUntil(cacheExerciseMedia());
    return;
  }
  if (event.data?.type === "GET_EXERCISE_MEDIA_STATUS") {
    event.waitUntil((async () => {
      await restoreStatus();
      event.source?.postMessage(mediaStatus);
    })());
    return;
  }
  if (event.data?.type !== "CACHE_URLS" || !Array.isArray(event.data.urls)) return;
  const urls = event.data.urls.filter((value) => {
    if (typeof value !== "string") return false;
    try {
      const url = new URL(value, self.location.origin);
      return url.origin === self.location.origin && url.pathname.startsWith("/_next/static/");
    } catch { return false; }
  });
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cacheStaticAssets(cache, urls)));
});
