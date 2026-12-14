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
const manifests = [];
let inflight = 0;
let maxInflight = 0;
let imageRequests = 0;
let transient = true;
let offline = false;
const navigations = [];
async function fakeFetch(input, options) {
  const url = new URL(typeof input === "string" ? input : input.url, origin);
  const pathname = url.pathname;
  assert.equal(url.origin, origin, "the worker never fetches external assets");
  if (pathname.endsWith("manifest.json")) manifests.push(pathname);
  if (pathname === "/dashboard" || pathname.startsWith("/workout/")) {
    navigations.push(pathname);
    if (offline) throw new TypeError("Network unavailable");
    return new Response("private account page", { headers: { "Content-Type": "text/html", "Cache-Control": "private, no-store" } });
  }
  if (offline) throw new TypeError("Network unavailable");
  if (pathname === "/exercises/manifest.json") return Response.json({ version: "test-v1", images });
  if (pathname === "/images/editorial/manifest.json") return Response.json({ assets: [{ local_path: "/images/editorial/landing.jpg" }] });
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
  cacheStore("ironpulse-fonts-v1");
  await dispatch("activate", {});
  assert.ok(!cacheStores.has("ironpulse-fonts-v1"));
  assert.ok(cacheStores.has("unrelated-cache"), "activation must preserve unrelated applications' caches");
  assert.ok(!cacheStores.has("ironpulse-shell-v2"));
  await dispatch("install", {});
  async function asset(url) {
    let response;
    await dispatch("fetch", { request: { url: new URL(url, origin).href, method: "GET", mode: "cors" }, respondWith: (promise) => { response = promise; } });
    assert.ok(response, `asset is intercepted: ${url}`);
    return response;
  }
  assert.deepEqual(manifests, [], "installation does not prefetch the app or media manifests");
  await asset("/manifest.json");
  await asset("/manifest.json");
  assert.deepEqual(manifests, ["/manifest.json"], "a browser manifest request is cached after the first visit");
  const warm = () => dispatch("message", { data: { type: "CACHE_EXERCISE_MEDIA" } });
  await Promise.all([warm(), warm()]);
  assert.ok(maxInflight <= 6 && maxInflight > 1, "media requests use bounded parallelism");
  assert.equal(messages.at(-1).state, "ready");
  assert.equal(messages.at(-1).cached, 20);
  const media = cacheStores.get(`ironpulse-media-${messages.at(-1).version}`);
  assert.equal(media.size, 20);
  assert.ok([...media.keys()].every(url => url.endsWith(".jpg")));
  assert.equal(imageRequests, 21, "the transient image failure was retried");
  await warm();
  assert.deepEqual(manifests, ["/manifest.json", "/exercises/manifest.json", "/images/editorial/manifest.json"]);
  assert.equal(imageRequests, 21, "repeat warming reuses cached photos");
  async function navigate(pathname) {
    let response;
    await dispatch("fetch", { request: { url: `${origin}${pathname}`, method: "GET", mode: "navigate" }, respondWith: (promise) => { response = promise; } });
    assert.ok(response, "private navigation has a network request with a generic offline fallback");
    return response;
  }
  const dashboard = await navigate("/dashboard");
  assert.equal(await dashboard.text(), "private account page", "online navigation returns the network response");
  offline = true;
  assert.equal((await asset(images[0])).headers.get("content-type"), "image/jpeg");
  assert.equal((await asset("/images/editorial/landing.jpg")).headers.get("content-type"), "image/jpeg");
  assert.equal((await asset("/icon.svg")).headers.get("content-type"), "image/svg+xml", "cached app icon is intercepted offline");
  assert.equal((await (await asset("/manifest.json")).json()).name, "IronPulse", "cached PWA manifest is intercepted offline");
  const bypass = [
    "https://fonts.googleapis.com/css2?family=Other", "https://fonts.gstatic.com/s/fixture/v1/subset.woff2",
    "https://example.supabase.co/auth/v1/user", "https://example.supabase.co/rest/v1/profiles?select=*",
    "https://example.supabase.co/images/photo.jpg", "https://example.supabase.co/_next/static/app.js",
    "/api", "/api/ai/coach", "/api/ai/generate-plan", "/api/images/abc.jpg", "/login?_rsc=private",
    "/exercises/manifest.json", "/exercises/catalog.json", "/images/editorial/manifest.json",
    "/exercises/curl/file.svg", "/anatomy/back.svg", "/exercises/curl/0.jpg?_rsc=test",
  ];
  for (const path of bypass) {
    for (const mode of ["navigate", "cors"]) {
      const fail = () => assert.fail(`Request must bypass worker: ${path}`);
      listeners.get("fetch")({ request: { url: new URL(path, origin).href, method: "GET", mode }, respondWith: fail, waitUntil: fail });
    }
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
  console.log("PASS: local shell and photos, bounded retry, manifest deduplication, offline fallback and network bypass");
}
run().catch((error) => { console.error(error); process.exitCode = 1; });
