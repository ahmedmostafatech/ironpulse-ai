const SHELL_CACHE = "ironpulse-shell-v8";
const FONT_CACHE = "ironpulse-fonts-v1";
const FONT_STYLESHEET = "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap";
const MEDIA_PREFIX = "ironpulse-media-";
const SHELL = ["/", "/about", "/exercises", "/offline", "/manifest.json", "/icon.svg"];
const PUBLIC_PAGES = new Set(["/", "/about", "/exercises", "/offline"]);
const SHELL_ASSETS = new Set(["/manifest.json", "/icon.svg"]);
const STATUS_KEY = "/__ironpulse_media_status.json";
const MANIFEST_PATH = "/exercises/manifest.json";
let warming;
let fontWarming;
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
  if (mediaStatus.version) activeMediaCache = MEDIA_PREFIX + mediaStatus.version.replace(/[^a-zA-Z0-9_.-]/g, "_");
}

function publicAsset(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value, self.location.origin);
    if (url.origin !== self.location.origin || url.search || url.hash) return null;
    return /^\/(?:exercises|images\/editorial|anatomy)\/[^?]+\.(?:jpg|jpeg|png|webp|avif|svg|json)$/i.test(url.pathname)
      ? url.pathname : null;
  } catch { return null; }
}

function googleFont(value) {
  try {
    const url = new URL(value);
    if (url.href === FONT_STYLESHEET) return "stylesheet";
    return url.protocol === "https:" && url.hostname === "fonts.gstatic.com" && !url.port && !url.username && !url.password
      && !url.search && !url.hash && /^\/s\/[^?]+\.woff2$/i.test(url.pathname) ? "font" : null;
  } catch { return null; }
}

async function cacheGoogleFont(url, cache) {
  const cached = await cache.match(url, { ignoreVary: true });
  if (cached) return cached;
  // Only Google's public CSS and font bytes are requested, without cookies.
  const response = await fetch(url, { mode: "cors", credentials: "omit", cache: "no-cache", signal: AbortSignal.timeout(15_000) });
  const type = response.headers.get("content-type") || "";
  const expected = googleFont(url) === "stylesheet" ? type.includes("text/css") : /^(?:font\/|application\/(?:font-woff|octet-stream))/.test(type);
  if (!response.ok || !expected) throw new Error("Google font unavailable");
  await cache.put(url, response.clone());
  return response;
}

async function cacheGoogleFonts() {
  if (fontWarming) return fontWarming;
  fontWarming = (async () => {
    try {
      const cache = await caches.open(FONT_CACHE);
      const stylesheet = await cacheGoogleFont(FONT_STYLESHEET, cache);
      const css = await stylesheet.text();
      const fonts = [...new Set([...css.matchAll(/url\(\s*["']?([^\s"')]+)["']?\s*\)/g)].map((match) => match[1]))];
      if (!fonts.length || fonts.length > 64 || fonts.some((url) => googleFont(url) !== "font")) throw new Error("Invalid Google font stylesheet");
      let cursor = 0;
      let complete = true;
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (cursor < fonts.length) {
          try { await cacheGoogleFont(fonts[cursor++], cache); }
          catch { complete = false; }
        }
      }));
      return complete;
    } catch { return false; }
  })().finally(() => { fontWarming = undefined; });
  return fontWarming;
}

function mediaRevision(library, editorial, anatomy) {
  // Refresh media when any source manifest changes, including editorial photos
  // and vendored anatomy independently of the exercise dataset revision.
  const content = JSON.stringify([editorial, anatomy]);
  let hash = 2166136261;
  for (let index = 0; index < content.length; index += 1) {
    hash = Math.imul(hash ^ content.charCodeAt(index), 16777619);
  }
  return `${library.version}-${(hash >>> 0).toString(16)}`;
}

async function manifest(path, required = true) {
  const shell = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(path, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error("Manifest unavailable");
    const value = await response.clone().json();
    await shell.put(path, response);
    return value;
  } catch (error) {
    const cached = await shell.match(path);
    if (cached) return cached.json();
    if (required) throw error;
    return null;
  }
}

async function download(path, cache) {
  if (await cache.match(path)) return;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(path, { cache: "no-cache", signal: AbortSignal.timeout(25_000) });
      if (!response.ok) throw new Error("Image unavailable");
      const type = response.headers.get("content-type") || "";
      if (!type.startsWith("image/") && !type.includes("application/json")) throw new Error("Unexpected media response");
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
      // Prepare every font subset/weight, including those the current page has
      // not displayed yet, before reporting that the offline library is ready.
      const fontsReady = cacheGoogleFonts();
      const library = await manifest(MANIFEST_PATH);
      if (typeof library.version !== "string" || !Array.isArray(library.images)) throw new Error("Invalid exercise manifest");
      if (library.images.some((image) => !publicAsset(image))) throw new Error("Exercise manifest contains an invalid local path");
      if (Number.isInteger(library.image_count) && library.image_count !== library.images.length) throw new Error("Exercise image count mismatch");
      const editorial = await manifest("/images/editorial/manifest.json", false);
      const anatomy = await manifest("/anatomy/manifest.json", false);
      const editorialAssets = editorial?.assets ?? editorial?.images ?? [];
      const anatomyAssets = anatomy?.assets ?? [];
      const paths = [...new Set([
        ...library.images,
        "/exercises/catalog.json",
        ...editorialAssets.map((entry) => typeof entry === "string" ? entry : entry.local_path ?? entry.path ?? entry.url),
        ...anatomyAssets.map((entry) => typeof entry === "string" ? entry : entry.local_path ?? entry.path),
      ].map(publicAsset).filter(Boolean))];
      const version = mediaRevision(library, editorial, anatomy);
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
      const ready = cached === paths.length && await fontsReady;
      await broadcast({ state: ready ? "ready" : quotaExceeded ? "storage_full" : "partial", cached, total: paths.length, failed, fontsReady: await fontsReady });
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
    await Promise.all(SHELL.map(async (path) => {
      try {
        const response = await fetch(path);
        if (response.ok) {
          if (PUBLIC_PAGES.has(path)) {
            const html = await response.clone().text();
            const assets = [...new Set([...html.matchAll(/(?:src|href)="(\/_next\/static\/[^"?#]+(?:\?[^"#]*)?)"/g)].map((match) => match[1].replace(/&amp;/g, "&")))];
            await Promise.all(assets.map(async (asset) => {
              try { if (!(await cache.match(asset))) await cache.add(asset); } catch { /* Retry on visit. */ }
            }));
          }
          await cache.put(path, response);
        }
      } catch { /* Optional pages may be unavailable during deployment. */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith("ironpulse-shell-") && key !== SHELL_CACHE).map((key) => caches.delete(key)));
    await restoreStatus();
    await self.clients.claim();
    await broadcast({});
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET") return;
  if (url.origin !== self.location.origin) {
    if (googleFont(url.href)) event.respondWith((async () => {
      const cache = await caches.open(FONT_CACHE);
      return cacheGoogleFont(url.href, cache);
    })());
    return;
  }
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
    // Personal dashboards, auth pages, APIs and health logs never enter a cache.
    if (!PUBLIC_PAGES.has(url.pathname)) return;
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) await (await caches.open(SHELL_CACHE)).put(url.pathname, response.clone());
        return response;
      } catch {
        return (await caches.match(url.pathname)) ?? new Response("Open IronPulse once while connected to prepare this page for offline use.", {
          status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
    })());
    event.waitUntil(cacheExerciseMedia());
    return;
  }
  if (publicAsset(url.pathname) || SHELL_ASSETS.has(url.pathname) || url.pathname.startsWith("/_next/static/")) {
    event.respondWith((async () => {
      if (publicAsset(url.pathname)) await restoreStatus();
      const hit = activeMediaCache && publicAsset(url.pathname)
        ? await (await caches.open(activeMediaCache)).match(request) ?? await caches.match(request)
        : await caches.match(request);
      if (hit) return hit;
      const response = await fetch(request);
      if (response.ok) await (await caches.open(SHELL_CACHE)).put(request, response.clone());
      return response;
    })());
  }
});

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
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await Promise.all(urls.map(async (path) => {
      try { if (!(await cache.match(path))) await cache.add(path); } catch { /* Retry next visit. */ }
    }));
  })());
});
