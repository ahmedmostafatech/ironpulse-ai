const SHELL_CACHE = "ironpulse-shell-v11";
const MEDIA_CACHE = "ironpulse-media-v10";
const PUBLIC_PAGES = new Set(["/", "/about", "/exercises", "/offline"]);
const SHELL_ASSETS = new Set(["/manifest.json", "/icon.svg"]);

function publicAsset(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value, self.location.origin);
    if (url.origin !== self.location.origin || url.search || url.hash) return null;
    return /^\/exercises\/.+\.jpe?g$/i.test(url.pathname) || /^\/images\/.+\.(?:jpe?g|png|webp|avif|svg)$/i.test(url.pathname)
      ? url.pathname : null;
  } catch { return null; }
}

function thumbnailSource(url) {
  if (url.pathname !== "/_next/image") return null;
  const path = publicAsset(url.searchParams.get("url"));
  return path?.startsWith("/exercises/") && path.endsWith("/0.jpg") ? path : null;
}

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith("ironpulse-fonts-")
      || (key.startsWith("ironpulse-shell-") && key !== SHELL_CACHE)
      || (key.startsWith("ironpulse-media-") && key !== MEDIA_CACHE)).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

// Prime just the anonymous shell for the area in use. Never fetch markup
// with account cookies, or walk img tags or media manifests.
async function cacheShell(path, loaded) {
  const cache = await caches.open(SHELL_CACHE);
  let response = await cache.match(path);
  if (!response) {
    response = await fetch(path, { credentials: "omit" });
    if (!response.ok || response.redirected || !response.headers.get("content-type")?.startsWith("text/html")) return;
    await cache.put(path, response.clone());
  }
  const html = await response.text();
  const assets = new Set(["/icon.svg"]);
  if (Array.isArray(loaded)) {
    for (const asset of loaded) {
      if (typeof asset === "string" && /^\/_next\/static\/[\w/-]+[\w.-]*\.(?:css|js)(?:\?[^#]*)?$/.test(asset)) {
        assets.add(asset);
      }
    }
  }
  for (const match of html.matchAll(/(?:src|href)="(\/_next\/static\/[^"?#]+(?:\?[^"#]*)?)"/g)) {
    if (!match[1].includes("/polyfills-")) assets.add(match[1].replace(/&amp;/g, "&"));
  }
  await Promise.all([...assets].map(async (asset) => {
    try { if (!(await cache.match(asset))) await cache.add(asset); } catch { /* Retry next visit. */ }
  }));
}

self.addEventListener("message", (event) => {
  if (event.data?.type !== "CACHE_SHELL" || !PUBLIC_PAGES.has(event.data.path)) return;
  event.waitUntil(cacheShell(event.data.path, event.data.assets).catch(() => { /* Offline or storage unavailable. */ }));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  // Do not call respondWith or waitUntil for Supabase, APIs or Next data requests.
  if (url.origin !== self.location.origin || url.pathname === "/api" || url.pathname.startsWith("/api/")
    || url.searchParams.has("_rsc") || request.headers?.has("RSC") || request.headers?.has("Authorization")) return;
  if (request.mode === "navigate") {
    if (url.pathname === "/dashboard" || url.pathname === "/nutrition" || url.pathname.startsWith("/workout/")) {
      // The cached offline route contains only the generic client shell. User data
      // is read from owner-scoped IndexedDB after the local auth session loads.
      event.respondWith(fetch(request).catch(async () => {
        const target = new URL("/offline", self.location.origin);
        if (url.pathname === "/nutrition") target.searchParams.set("space", "nutrition");
        if (url.pathname.startsWith("/workout/")) target.searchParams.set("session", decodeURIComponent(url.pathname.slice(9)));
        return Response.redirect(target.toString(), 302);
      }));
      return;
    }
    if (!PUBLIC_PAGES.has(url.pathname)) return;
    event.respondWith(fetch(request).catch(async () => {
      const page = await caches.match(url.pathname);
      if (page) return page;
      // The installed app starts at /. Reuse an already prepared shell
      // without downloading the landing page or the library on install.
      if (url.pathname === "/") {
        for (const path of ["/offline", "/exercises"]) {
          if (await caches.match(path)) return Response.redirect(new URL(path, self.location.origin).href, 302);
        }
      }
      return new Response("افتح التطبيق مرة وانت متصل بالنت.", {
        status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }));
    return;
  }
  const original = thumbnailSource(url);
  const image = original || publicAsset(url.href);
  if (!image && !SHELL_ASSETS.has(url.pathname) && !url.pathname.startsWith("/_next/static/")) return;
  event.respondWith(cachedAsset(request, image, original));
});

async function cachedAsset(request, image, original) {
  let cache;
  try {
    cache = await caches.open(image ? MEDIA_CACHE : SHELL_CACHE);
    const hit = await cache.match(request) || (original && await cache.match(original));
    if (hit) return hit;
  } catch { /* Storage may be disabled. The network still works. */ }
  const response = await fetch(request);
  if (cache && response.ok && !response.redirected && (!image || response.headers.get("content-type")?.startsWith("image/"))) {
    try { await cache.put(request, response.clone()); } catch { /* Quota errors must not break a successful response. */ }
  }
  return response;
}
