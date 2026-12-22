// Execute the shipped service worker with browser primitives and controlled
// Cache Storage/network behavior. No authenticated HTML may enter shell caches.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");
const origin = "https://ironpulse.test";
const source = readFileSync("public/sw.js", "utf8");

function worker() {
  const listeners = new Map(); const stores = new Map(); const requests = []; const writes = [];
  let offline = false;
  const key = input => new URL(typeof input === "string" ? input : input.url, origin).href;
  async function fetch(input, options) {
    const url = new URL(key(input)); requests.push({ url: url.href, options });
    if (offline) throw new TypeError("Network unavailable");
    if (url.pathname === "/nutrition") return new Response("private-owner-123-meal-data", {
      headers: { "Content-Type": "text/html", "Cache-Control": "private, no-store" },
    });
    if (url.pathname === "/offline") {
      assert.equal(options?.credentials, "omit", "shell prefetch must exclude account cookies");
      return new Response('<html><main>Generic client shell</main><script src="/_next/static/nutrition.js"></script></html>', {
        headers: { "Content-Type": "text/html" },
      });
    }
    return new Response("public static asset");
  }
  const cache = name => {
    if (!stores.has(name)) stores.set(name, new Map()); const store = stores.get(name);
    return {
      match: async input => store.get(key(input))?.clone(),
      put: async (input, response) => { writes.push(key(input)); store.set(key(input), response.clone()); },
      add: async input => { writes.push(key(input)); store.set(key(input), await fetch(input)); },
    };
  };
  vm.runInNewContext(source, {
    URL, Response, fetch,
    self: { location: { origin }, addEventListener: (name, callback) => listeners.set(name, callback),
      skipWaiting: async () => undefined, clients: { claim: async () => undefined } },
    caches: { open: async name => cache(name), keys: async () => [...stores.keys()], delete: async name => stores.delete(name),
      match: async input => { for (const store of stores.values()) { const hit = store.get(key(input)); if (hit) return hit.clone(); } } },
  });
  async function message(data) {
    const pending = []; listeners.get("message")({ data, waitUntil: promise => pending.push(promise) });
    await Promise.all(pending);
  }
  function dispatch(path, { method = "GET", mode = "navigate", headers = new Headers() } = {}) {
    let response; let intercepted = false; let waitCalls = 0;
    listeners.get("fetch")({ request: { url: new URL(path, origin).href, method, mode, headers },
      respondWith: value => { intercepted = true; response = Promise.resolve(value); }, waitUntil: () => { waitCalls++; } });
    return { intercepted, response, waitCalls };
  }
  return { stores, requests, writes, cache, message, dispatch, setOffline: value => { offline = value; } };
}

test("offline nutrition navigation redirects to the generic nutrition shell without private URL data", async () => {
  const browser = worker(); browser.setOffline(true);
  const navigation = browser.dispatch("/nutrition?owner=private-owner-123&meal=private-meal-id");
  assert.equal(navigation.intercepted, true);
  const response = await navigation.response;
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), `${origin}/offline?space=nutrition`);
  assert.equal(browser.requests.length, 1, "private navigation tries the network first");
  assert.equal(browser.stores.size, 0); assert.equal(browser.writes.length, 0);
});

test("online nutrition returns private network HTML without caching it", async () => {
  const browser = worker();
  const response = await browser.dispatch("/nutrition").response;
  assert.equal(await response.text(), "private-owner-123-meal-data");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(browser.writes.length, 0); assert.equal(browser.stores.size, 0);
});

test("nutrition API writes and reads bypass all service worker response and cache handling", () => {
  const browser = worker();
  for (const method of ["POST", "GET", "PUT", "DELETE"]) {
    const request = browser.dispatch("/api/commands/nutrition", { method, mode: "cors" });
    assert.equal(request.intercepted, false, `${method} nutrition command must reach authenticated server`);
    assert.equal(request.waitCalls, 0);
  }
  for (const path of ["/api/commands/nutrition?owner=private-owner-123", "https://project.supabase.co/rest/v1/nutrition_records"]) {
    const request = browser.dispatch(path, { mode: "cors" });
    assert.equal(request.intercepted, false); assert.equal(request.waitCalls, 0);
  }
  assert.equal(browser.requests.length, 0); assert.equal(browser.writes.length, 0);
});

test("anonymous offline shell is cached, served offline, and nutrition pages cannot be primed", async () => {
  const browser = worker();
  await browser.message({ type: "CACHE_SHELL", path: "/nutrition", assets: ["/_next/static/private.js"] });
  assert.equal(browser.requests.length, 0, "private nutrition markup cannot be primed");
  await browser.message({ type: "CACHE_SHELL", path: "/offline", assets: ["/_next/static/loaded-nutrition.js", "/nutrition"] });
  assert.equal(browser.requests.find(request => new URL(request.url).pathname === "/offline").options.credentials, "omit");
  assert.equal(browser.requests.some(request => new URL(request.url).pathname === "/nutrition"), false);
  assert.ok(browser.writes.includes(`${origin}/offline`));
  assert.ok(browser.writes.includes(`${origin}/_next/static/nutrition.js`));
  assert.ok(browser.writes.includes(`${origin}/_next/static/loaded-nutrition.js`));
  browser.setOffline(true);
  const response = await browser.dispatch("/offline?space=nutrition").response;
  assert.equal(response.status, 200);
  const html = await response.text(); assert.match(html, /Generic client shell/); assert.doesNotMatch(html, /private-owner-123/);
  for (const store of browser.stores.values()) for (const url of store.keys()) {
    assert.notEqual(new URL(url).pathname, "/nutrition"); assert.equal(new URL(url).search, "");
  }
});

test("authenticated and RSC nutrition requests bypass shell interception", () => {
  const browser = worker();
  const cases = [
    ["/nutrition", new Headers({ Authorization: "Bearer opaque-test-value" })],
    ["/nutrition", new Headers({ RSC: "1" })], ["/nutrition?_rsc=private-data", new Headers()],
  ];
  for (const [path, headers] of cases) {
    const request = browser.dispatch(path, { headers });
    assert.equal(request.intercepted, false); assert.equal(request.waitCalls, 0);
  }
  assert.equal(browser.requests.length, 0); assert.equal(browser.writes.length, 0);
});

test("offline nutrition never serves stale private HTML even if a cache contains it", async () => {
  const browser = worker();
  await browser.cache("unrelated-stale-cache").put("/nutrition", new Response("old-owner-private-nutrition"));
  browser.setOffline(true);
  const response = await browser.dispatch("/nutrition").response;
  assert.equal(response.status, 302); assert.equal(response.headers.get("location"), `${origin}/offline?space=nutrition`);
  assert.doesNotMatch(await response.text(), /old-owner-private-nutrition/);
});
