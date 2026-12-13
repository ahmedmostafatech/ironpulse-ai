// node src/lib/offline/exercise-media.test.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const listeners = new Map();
const cacheStores = new Map();
const messages = [];
const origin = "https://ironpulse.test";
const key = (value) => new URL(typeof value === "string" ? value : value.url, origin).href;
const cacheStore = (name) => {
  if (!cacheStores.has(name)) cacheStores.set(name, new Map());
  const store = cacheStores.get(name);
  return {
    match: async (url) => store.get(key(url))?.clone(),
    put: async (url, response) => { store.set(key(url), response.clone()); },
    add: async (url) => { store.set(key(url), await fakeFetch(url)); },
  };
};
const images = Array.from({ length: 19 }, (_, index) => `/exercises/movement-${index}/0.jpg`);
const fontStylesheet = "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap";
const fonts = Array.from({ length: 7 }, (_, index) => `https://fonts.gstatic.com/s/fixture/v1/subset-${index}.woff2`);
let inflight = 0;
let maxInflight = 0;
let imageRequests = 0;
let transient = true;
let offline = false;
let editorialRevision = 1;
let fontRequests = 0;
let fontInflight = 0;
let maxFontInflight = 0;
let missingFont = true;
const navigations = [];
async function fakeFetch(input, options) {
  const url = new URL(typeof input === "string" ? input : input.url, origin);
  const pathname = url.pathname;
  if (url.origin !== origin) {
    assert.equal(options?.credentials, "omit", "public font warming never sends credentials");
    assert.equal(options?.mode, "cors", "font bytes must be readable, not opaque responses");
    if (offline) throw new TypeError("Network unavailable");
    if (url.href === fontStylesheet) return new Response(fonts.map((font) => `@font-face { font-family: 'fixture'; src: url(${font}) format('woff2'); }`).join("\n"), { headers: { "Content-Type": "text/css", Vary: "Origin" } });
    assert.ok(fonts.includes(url.href), "font warming follows only the stylesheet's public font URLs");
    fontRequests += 1; fontInflight += 1; maxFontInflight = Math.max(maxFontInflight, fontInflight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    fontInflight -= 1;
    if (missingFont && url.href === fonts[6]) return new Response("unavailable", { status: 503 });
    return new Response(new Uint8Array([119, 79, 70, 50]), { headers: { "Content-Type": "font/woff2" } });
  }
  if (pathname === "/dashboard" || pathname.startsWith("/workout/")) {
    navigations.push(pathname);
    if (offline) throw new TypeError("Network unavailable");
    return new Response("private account page", { headers: { "Content-Type": "text/html", "Cache-Control": "private, no-store" } });
  }
  if (offline) throw new TypeError("Network unavailable");
  if (pathname === "/exercises/manifest.json") return Response.json({ version: "test-v1", images });
  if (pathname === "/images/editorial/manifest.json") return Response.json({ revision: editorialRevision, assets: [{ local_path: "/images/editorial/landing.jpg" }] });
  if (pathname === "/anatomy/manifest.json") return Response.json({ assets: ["/anatomy/front.svg", "/anatomy/back.svg"] });
  if (pathname.startsWith("/anatomy/") && pathname.endsWith(".svg")) return new Response("<svg><polygon points='0,0 1,1 0,1'/></svg>", { headers: { "Content-Type": "image/svg+xml" } });
  if (pathname === "/exercises/catalog.json") return Response.json([{ slug: "movement" }]);
  if (pathname === "/manifest.json") return Response.json({ name: "IronPulse" });
  if (pathname === "/icon.svg") return new Response("<svg></svg>", { headers: { "Content-Type": "image/svg+xml" } });
  if (pathname.endsWith(".jpg")) {
    imageRequests += 1; inflight += 1; maxInflight = Math.max(maxInflight, inflight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    inflight -= 1;
    if (pathname === images[3] && transient) { transient = false; return new Response("retry", { status: 503 }); }
    return new Response(new Uint8Array([255, 216, 255, 217]), { headers: { "Content-Type": "image/jpeg" } });
  }
  return new Response("<html></html>", { headers: { "Content-Type": "text/html" } });
}
const context = vm.createContext({
  Response, URL, AbortSignal, setTimeout, fetch: fakeFetch,
  self: {
    location: { origin },
    clients: { matchAll: async () => [{ postMessage: (message) => messages.push({ ...message }) }], claim: async () => {} },
    skipWaiting: async () => {},
    addEventListener: (type, listener) => listeners.set(type, listener),
  },
  caches: {
    open: async (name) => cacheStore(name),
    keys: async () => [...cacheStores.keys()],
    delete: async (name) => cacheStores.delete(name),
    match: async (url) => {
      for (const store of cacheStores.values()) { const response = store.get(key(url)); if (response) return response.clone(); }
    },
  },
});
vm.runInContext(fs.readFileSync("public/sw.js", "utf8"), context);
async function dispatch(type, event) {
  const waits = [];
  listeners.get(type)({ ...event, waitUntil: (promise) => waits.push(promise) });
  await Promise.all(waits);
}
async function run() {
  cacheStore("unrelated-cache"); cacheStore("ironpulse-shell-v2");
  await dispatch("activate", {});
  assert.ok(cacheStores.has("unrelated-cache"), "activation must preserve unrelated applications' caches");
  assert.ok(!cacheStores.has("ironpulse-shell-v2"));
  await dispatch("install", {});
  await dispatch("message", { data: { type: "CACHE_EXERCISE_MEDIA" } });
  assert.ok(maxInflight <= 6 && maxInflight > 1, "media requests use bounded parallelism");
  assert.ok(maxFontInflight <= 4 && maxFontInflight > 1, "font requests use bounded parallelism");
  assert.equal(messages.at(-1).state, "partial", "offline readiness waits for every font subset, including ones not displayed yet");
  assert.equal(messages.at(-1).fontsReady, false);
  missingFont = false;
  const downloadedFonts = fontRequests;
  await dispatch("message", { data: { type: "CACHE_EXERCISE_MEDIA" } });
  assert.equal(fontRequests, downloadedFonts + 1, "font retry resumes only the missing bytes");
  assert.equal(messages.at(-1).state, "ready");
  assert.equal(messages.at(-1).fontsReady, true);
  assert.equal(cacheStores.get("ironpulse-fonts-v1").size, fonts.length + 1, "all stylesheet and font bytes exist before ready");
  assert.equal(messages.at(-1).cached, 23);
  const firstMediaCache = `ironpulse-media-${messages.at(-1).version}`;
  assert.equal(cacheStores.get(firstMediaCache).size, 23);
  assert.ok((await cacheStore(firstMediaCache).match("/anatomy/back.svg")).headers.get("content-type").startsWith("image/"), "anatomy bytes are saved before reporting ready");
  const previousRequests = imageRequests;
  await dispatch("message", { data: { type: "CACHE_EXERCISE_MEDIA" } });
  assert.equal(imageRequests, previousRequests, "repeat warming resumes from actual cached bytes");
  editorialRevision += 1;
  await dispatch("message", { data: { type: "CACHE_EXERCISE_MEDIA" } });
  assert.equal(messages.at(-1).state, "ready");
  assert.notEqual(`ironpulse-media-${messages.at(-1).version}`, firstMediaCache, "an editorial change refreshes the media revision independently of exercises");
  assert.ok(!cacheStores.has(firstMediaCache), "old media cache is retired after the new revision is complete");
  async function navigate(pathname) {
    let response;
    await dispatch("fetch", { request: { url: `${origin}${pathname}`, method: "GET", mode: "navigate" }, respondWith: (promise) => { response = promise; } });
    assert.ok(response, "private navigation has a network request with a generic offline fallback");
    return response;
  }
  const dashboard = await navigate("/dashboard");
  assert.equal(await dashboard.text(), "private account page", "online navigation returns the network response");
  offline = true;
  async function asset(url) {
    let response;
    await dispatch("fetch", { request: { url: new URL(url, origin).href, method: "GET", mode: "cors" }, respondWith: (promise) => { response = promise; } });
    assert.ok(response, `offline asset is intercepted: ${url}`);
    return response;
  }
  assert.match(await (await asset(fontStylesheet)).text(), /@font-face/, "Google stylesheet is served on the first offline reload");
  for (const font of fonts) assert.equal((await (await asset(font)).arrayBuffer()).byteLength, 4, "unused font subsets are already available offline");
  assert.equal((await asset("/icon.svg")).headers.get("content-type"), "image/svg+xml", "cached app icon is intercepted offline");
  assert.equal((await (await asset("/manifest.json")).json()).name, "IronPulse", "cached PWA manifest is intercepted offline");
  for (const url of ["https://fonts.googleapis.com/css2?family=Other", "https://fonts.gstatic.com/private/account.json", "https://evil.example/font.woff2", `${origin}/api/private`, `${origin}/login?_rsc=private`]) {
    let intercepted = false;
    await dispatch("fetch", { request: { url, method: "GET", mode: "cors" }, respondWith: () => { intercepted = true; } });
    assert.equal(intercepted, false, "unapproved external URLs and private data stay outside caches");
  }
  const offlineDashboard = await navigate("/dashboard");
  assert.equal(offlineDashboard.status, 302);
  assert.equal(offlineDashboard.headers.get("location"), `${origin}/offline`, "offline dashboard redirects to the generic client shell");
  const session = "plan-id__2";
  const offlineWorkout = await navigate(`/workout/${session}`);
  assert.equal(offlineWorkout.status, 302);
  assert.equal(offlineWorkout.headers.get("location"), `${origin}/offline?session=${session}`, "offline workout keeps only its session identifier");
  assert.deepEqual(navigations, ["/dashboard", "/dashboard", `/workout/${session}`], "private routes always try the network first");
  assert.ok([...cacheStores.values()].every((store) => [...store.keys()].every((url) => {
    const pathname = new URL(url).pathname;
    return pathname !== "/dashboard" && !pathname.startsWith("/workout/");
  })), "neither online private HTML nor offline redirects enter Cache Storage");
  console.log("PASS: exercise/editorial/anatomy byte caching, Google CSS and complete font bytes before ready, bounded workers, retry/resume, first offline font/icon/manifest requests, independent revisions, unrelated-cache preservation, private-route exclusion");
}
run().catch((error) => { console.error(error); process.exitCode = 1; });
