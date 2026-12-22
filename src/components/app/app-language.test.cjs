// Executes real provider/menu logic with controlled hook scheduling, auth and
// fake IndexedDB. This is not browser, DOM hydration or visual verification.
const assert = require("node:assert/strict");
const { test, beforeEach, afterEach, after } = require("node:test");
require("fake-indexeddb/auto");
const Dexie = require("dexie").default;
require("tsx/cjs/api").register({ tsconfig: "tsconfig.json" });
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
globalThis.React = React;
require.extensions[".css"] = () => {};

let activeHost;
const originalHooks = Object.fromEntries(["useState", "useRef", "useCallback", "useEffect", "useContext"]
  .map(name => [name, React[name]]));
const sameDependencies = (left, right) => left && right && left.length === right.length
  && left.every((value, index) => Object.is(value, right[index]));
for (const name of Object.keys(originalHooks)) {
  React[name] = (...args) => activeHost ? activeHost[name](...args) : originalHooks[name](...args);
}

class HookHost {
  constructor(component, props = {}, context) {
    this.component = component; this.props = props; this.context = context;
    this.slots = []; this.cursor = 0; this.effects = []; this.dirty = true;
  }
  render() {
    this.cursor = 0; this.dirty = false;
    activeHost = this;
    try { this.output = this.component(this.props); } finally { activeHost = undefined; }
    return this.output;
  }
  flush() {
    for (let pass = 0; pass < 20 && (this.dirty || this.effects.length); pass++) {
      if (this.dirty) this.render();
      const pending = this.effects.splice(0);
      for (const { slot, effect } of pending) { slot.cleanup?.(); slot.cleanup = effect(); }
    }
    assert.equal(this.dirty || Boolean(this.effects.length), false, "hook host settled");
    return this.output;
  }
  useState(initial) {
    const index = this.cursor++;
    if (!this.slots[index]) this.slots[index] = { value: typeof initial === "function" ? initial() : initial };
    const slot = this.slots[index];
    return [slot.value, value => {
      const next = typeof value === "function" ? value(slot.value) : value;
      if (!Object.is(next, slot.value)) { slot.value = next; this.dirty = true; }
    }];
  }
  useRef(initial) {
    const index = this.cursor++;
    return this.slots[index] ??= { current: initial };
  }
  useCallback(callback, dependencies) {
    const index = this.cursor++;
    if (!sameDependencies(this.slots[index]?.dependencies, dependencies)) this.slots[index] = { value: callback, dependencies };
    return this.slots[index].value;
  }
  useEffect(effect, dependencies) {
    const index = this.cursor++;
    const slot = this.slots[index] ??= {};
    if (!sameDependencies(slot.dependencies, dependencies)) {
      slot.dependencies = dependencies;
      this.effects.push({ slot, effect });
    }
  }
  useContext() { return this.context; }
  unmount() { for (const slot of this.slots) slot.cleanup?.(); }
}

const accountA = "10000000-0000-4000-8000-000000000001";
const accountB = "10000000-0000-4000-8000-000000000002";
const storage = new Map();
const subscriptions = new Set();
const remoteProfiles = new Map();
const profileWrites = [];
const hosts = [];
let online = false;
let authenticatedOwner = null;
let profileReadOverride;
const windowEvents = new EventTarget();
const documentEvents = new EventTarget();
const root = { lang: "ar", dir: "rtl", dataset: {} };
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => { storage.set(key, String(value)); },
};
globalThis.window = {
  setTimeout, clearTimeout, setInterval, clearInterval,
  addEventListener: windowEvents.addEventListener.bind(windowEvents),
  removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
};
globalThis.document = {
  documentElement: root,
  querySelector: () => ({ setAttribute() {} }),
  addEventListener: documentEvents.addEventListener.bind(documentEvents),
  removeEventListener: documentEvents.removeEventListener.bind(documentEvents),
};
Object.defineProperty(globalThis, "navigator", { configurable: true, get: () => ({ onLine: online }) });
globalThis.fetch = async url => {
  assert.equal(url, "/api/commands/profile");
  return new Response("{}", { status: 503 });
};

function stubModule(file, exports) {
  const filename = require.resolve(file);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}
function remoteQuery(table) {
  let owner; let write;
  const result = () => {
    if (write) {
      profileWrites.push(structuredClone(write));
      remoteProfiles.set(write.user_id, structuredClone(write));
      return { data: null, error: null };
    }
    return { data: table === "profiles" ? structuredClone(profileReadOverride ?? remoteProfiles.get(owner) ?? null) : [], error: null };
  };
  const query = {
    select: () => query, eq: (key, value) => { if (key === "user_id") owner = value; return query; },
    order: () => query, limit: () => query, abortSignal: () => query,
    upsert: value => { assert.equal(table, "profiles"); write = value; return query; },
    maybeSingle: async () => result(),
    then: (resolve, reject) => Promise.resolve(result()).then(resolve, reject),
  };
  return query;
}
stubModule("../../lib/supabase/browser.ts", { createClient: () => ({
  auth: {
    onAuthStateChange: callback => {
      subscriptions.add(callback);
      return { data: { subscription: { unsubscribe: () => subscriptions.delete(callback) } } };
    },
    getSession: async () => ({ data: { session: authenticatedOwner ? { user: { id: authenticatedOwner } } : null }, error: null }),
  },
  from: remoteQuery,
}) });
stubModule("./AppShell.tsx", { AppShell: ({ children }) => children });
stubModule("../pwa-register.tsx", { PwaRegister: () => null });
stubModule("../../lib/offline/plan-photos.ts", { savePlanPhotos: async () => "empty" });
stubModule("next/navigation", { usePathname: () => "/nutrition" });
stubModule("next/link", { __esModule: true, default: ({ children, prefetch, ...props }) => React.createElement("a", props, children) });
const { db } = require("../../lib/offline/db.ts");
const { defaultProfile } = require("../../lib/app/types.ts");
const { AppProvider } = require("./AppProvider.tsx");
const { AccountMenu } = require("./AccountMenu.tsx");
const { GoalsEditor } = require("../nutrition/GoalsEditor.tsx");

function mountProvider() {
  const host = new HookHost(AppProvider, { children: null });
  hosts.push(host); host.render();
  return host;
}
function contextOf(host) { host.flush(); return host.output.props.value; }
function emitAuth(id) {
  authenticatedOwner = id;
  for (const callback of subscriptions) callback("SIGNED_IN", id ? { user: { id } } : null);
}
async function settle(host, predicate, label) {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    host.flush();
    if (await predicate(contextOf(host))) return;
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  assert.fail(`Timed out: ${label}`);
}
async function authenticate(host, id) {
  host.flush(); emitAuth(id);
  await settle(host, value => value.userId === id && value.profileReady, "profile hydration");
  return contextOf(host);
}
function nodesOf(node, predicate, found = []) {
  if (Array.isArray(node)) { for (const child of node) nodesOf(child, predicate, found); }
  else if (node && typeof node === "object") {
    if (predicate(node)) found.push(node);
    nodesOf(node.props?.children, predicate, found);
  }
  return found;
}
function openMenu(provider) {
  const menu = new HookHost(AccountMenu, { onOpenCoach() {} }, contextOf(provider));
  hosts.push(menu); menu.flush();
  nodesOf(menu.output, node => node.type === "button" && node.props["aria-controls"] === "account-menu")[0].props.onClick();
  menu.flush();
  return menu;
}
function goalsMarkup(provider) {
  const value = contextOf(provider);
  return renderToStaticMarkup(React.createElement(provider.output.type, { value },
    React.createElement(GoalsEditor, { onSave: async () => {}, onCancel() {} })));
}

beforeEach(async () => {
  storage.clear(); subscriptions.clear(); remoteProfiles.clear(); profileWrites.length = 0;
  online = false; authenticatedOwner = null; profileReadOverride = undefined;
  root.lang = "ar"; root.dir = "rtl"; root.dataset = {};
  db.close(); await db.delete(); await db.open();
});
afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) host.unmount();
  await new Promise(resolve => setTimeout(resolve, 0));
});
after(async () => { db.close(); await db.delete(); });

test("SSR and first client render use identical neutral markup before explicit English preferences load", () => {
  storage.set("ironpulse-display", JSON.stringify({ language: "en", theme: "dark", senior_mode: false }));
  const ssr = renderToStaticMarkup(React.createElement(AppProvider, { children: "private child" }));
  const host = mountProvider();
  assert.equal(renderToStaticMarkup(host.output), ssr);
  assert.match(ssr, /data-app-loading="true"/);
  assert.doesNotMatch(ssr, /private child/);
  host.flush(); emitAuth(null); host.flush();
  assert.equal(contextOf(host).language, "en");
  assert.equal(root.lang, "en"); assert.equal(root.dir, "ltr");
});

test("a fresh authenticated account defaults to Arabic without inheriting public English", async () => {
  storage.set("ironpulse-display", JSON.stringify({ language: "en", theme: "dark", senior_mode: false }));
  const host = mountProvider();
  const value = await authenticate(host, accountA);
  assert.equal(value.profile.language, "ar"); assert.equal(value.language, "ar");
  assert.equal(root.lang, "ar"); assert.equal(root.dir, "rtl");
  assert.equal((await db.profiles.get(accountA)).profile.language, "ar");
});

test("guest preference updates start Arabic and reload offline English without profile data", async () => {
  const host = mountProvider(); host.flush(); emitAuth(null); host.flush();
  assert.equal(contextOf(host).language, "ar");
  // The account menu is reachable after sign-in; the guest update API also
  // keeps its existing display-only behavior without inventing a guest menu.
  await contextOf(host).updateProfile({ language: "en" }); host.flush();
  assert.equal(root.lang, "en"); assert.equal(root.dir, "ltr");
  assert.equal(await db.profiles.count(), 0); assert.equal(profileWrites.length, 0);
  host.unmount(); hosts.splice(hosts.indexOf(host), 1);
  const reloaded = mountProvider(); reloaded.flush(); emitAuth(null); reloaded.flush();
  assert.equal(contextOf(reloaded).language, "en");
  assert.equal(await db.profiles.count(), 0);
});

test("the actual language selector waits for profile initialization", async () => {
  const host = mountProvider(); host.flush();
  const loadingMenu = openMenu(host);
  assert.equal(nodesOf(loadingMenu.output, node => node.type === "select")[0].props.disabled, true);
  await authenticate(host, accountA);
  loadingMenu.context = contextOf(host); loadingMenu.dirty = true; loadingMenu.flush();
  nodesOf(loadingMenu.output, node => node.type === "button" && node.props["aria-controls"] === "account-menu")[0].props.onClick();
  loadingMenu.flush();
  assert.equal(nodesOf(loadingMenu.output, node => node.type === "select")[0].props.disabled, false);
});

for (const language of ["ar", "en"]) {
  test(`own cached ${language} profile survives cleanup and offline hydration`, async () => {
    await db.profiles.put({ id: accountA, profile: { ...defaultProfile, user_id: accountA, language }, dirty: false });
    const host = mountProvider();
    const value = await authenticate(host, accountA);
    assert.equal(value.profile.language, language); assert.equal(value.language, language);
    assert.equal(root.lang, language); assert.equal(root.dir, language === "ar" ? "rtl" : "ltr");
  });
}

for (const fixture of [
  { name: "explicit preferences English", preferences: { language: "en" }, preferred_language: "ar", expected: "en" },
  { name: "explicit preferences Arabic", preferences: { language: "ar" }, preferred_language: "en", expected: "ar" },
  { name: "column fallback English", preferences: { language: "invalid" }, preferred_language: "en", expected: "en" },
]) {
  test(`authenticated remote hydration honors ${fixture.name}`, async () => {
    online = true;
    remoteProfiles.set(accountA, { user_id: accountA, display_name: "Owned profile", ...fixture });
    const host = mountProvider();
    const value = await authenticate(host, accountA);
    assert.equal(value.language, fixture.expected);
    assert.equal((await db.profiles.get(accountA)).profile.language, fixture.expected);
  });
}

test("a foreign remote profile cannot supply another account's language", async () => {
  online = true;
  profileReadOverride = { user_id: accountB, preferred_language: "en", preferences: { language: "en" } };
  const host = mountProvider();
  assert.equal((await authenticate(host, accountA)).language, "ar");
  assert.equal((await db.profiles.get(accountA)).profile.language, "ar");
  assert.equal(await db.profiles.get(accountB), undefined);
});

test("reachable account selector persists English through real updateProfile, offline reload and translated nutrition", async () => {
  const host = mountProvider(); await authenticate(host, accountA);
  const menu = openMenu(host);
  const selector = nodesOf(menu.output, node => node.type === "select")[0];
  assert.ok(selector, "opened account menu exposes language selection");
  assert.equal(selector.props.disabled, false); assert.equal(selector.props.value, "ar");
  assert.deepEqual(nodesOf(selector, node => node.type === "option").map(node => node.props.value).sort(), ["ar", "en"]);
  selector.props.onChange({ target: { value: "en" } });
  await settle(host, async value => value.language === "en" && (await db.profiles.get(accountA))?.dirty === true, "language selection persistence");
  assert.equal(root.lang, "en"); assert.equal(root.dir, "ltr");
  assert.match(goalsMarkup(host), /Your optional daily targets/);
  assert.doesNotMatch(goalsMarkup(host), /أهدافك اليومية الاختيارية/);
  const publicValue = JSON.parse(storage.get("ironpulse-display"));
  assert.equal(publicValue.language, "en");
  assert.deepEqual(Object.keys(publicValue).sort(), ["language", "senior_mode", "theme"]);
  host.unmount(); hosts.splice(hosts.indexOf(host), 1);
  const reloaded = mountProvider();
  assert.equal((await authenticate(reloaded, accountA)).language, "en");
  assert.match(goalsMarkup(reloaded), /Your optional daily targets/);
  await contextOf(reloaded).updateProfile({ language: "ar" }); reloaded.flush();
  assert.match(goalsMarkup(reloaded), /أهدافك اليومية الاختيارية/);
  assert.equal(root.lang, "ar"); assert.equal(root.dir, "rtl");
});

test("selecting a language preserves canonical profile-command recovery metadata", async () => {
  const metadata = { canonical_revision: 7, canonical_display_name: true, legacy_display_name: "Original legacy name" };
  await db.profiles.put({ id: accountA, profile: { ...defaultProfile, user_id: accountA, display_name: "Canonical name" },
    dirty: false, ...metadata });
  const host = mountProvider(); await authenticate(host, accountA);
  const menu = openMenu(host);
  nodesOf(menu.output, node => node.type === "select")[0].props.onChange({ target: { value: "en" } });
  await settle(host, value => value.language === "en", "selector language update");
  const saved = await db.profiles.get(accountA);
  assert.equal(saved.profile.language, "en"); assert.equal(saved.profile.display_name, "Canonical name");
  assert.equal(saved.dirty, true);
  for (const [key, value] of Object.entries(metadata)) assert.equal(saved[key], value);
  assert.equal(await db.sync_queue.count(), 0, "language selection does not invent a display-name command");
});

test("language updates sync both existing profile fields and acknowledge only persisted preferences", async () => {
  online = true;
  const host = mountProvider(); await authenticate(host, accountA);
  await contextOf(host).updateProfile({ language: "en" });
  await settle(host, async value => value.language === "en" && (await db.profiles.get(accountA))?.dirty === false
    && profileWrites.length > 0, "profile synchronization");
  const sent = profileWrites.at(-1);
  assert.equal(sent.user_id, accountA); assert.equal(sent.preferred_language, "en");
  assert.equal(sent.preferences.language, "en");
  assert.equal((await db.profiles.get(accountA)).profile.language, "en");
});

test("offline account A to fresh B to A restores each account's own language", async () => {
  const host = mountProvider(); await authenticate(host, accountA);
  await contextOf(host).updateProfile({ language: "en" }); host.flush();
  assert.equal(contextOf(host).language, "en");
  host.flush(); emitAuth(accountB); host.flush();
  assert.equal(contextOf(host).language, "ar", "account boundary immediately clears A's display before B hydration");
  await settle(host, value => value.userId === accountB && value.profileReady, "account B hydration");
  assert.equal(contextOf(host).language, "ar");
  assert.equal((await db.profiles.get(accountB)).profile.language, "ar");
  await authenticate(host, accountA);
  assert.equal(contextOf(host).language, "en");
  assert.equal((await db.profiles.get(accountA)).profile.language, "en");
  assert.equal((await db.profiles.get(accountB)).profile.language, "ar");
});

for (const returnToAccountA of [false, true]) {
  const accountPath = returnToAccountA ? "A to B to A" : "A to B";
  test(`delayed remote preference publish is fenced after ${accountPath}`, { timeout: 5_000 }, async () => {
    online = true;
    remoteProfiles.set(accountA, { user_id: accountA, display_name: "First A hydration", preferences: { language: "en" } });
    const host = mountProvider(); host.flush();
    let readCompleted; let resumeRead; let paused = false;
    const afterRead = new Promise(resolve => { readCompleted = resolve; });
    const resumed = new Promise(resolve => { resumeRead = resolve; });
    const originalGet = db.profiles.get;
    db.profiles.get = async function (key) {
      const current = await originalGet.call(this, key);
      // This is the post-commit remote profile read immediately before React
      // publication, rather than either earlier transactional baseline read.
      if (key === accountA && !Dexie.currentTransaction && current?.profile.language === "en" && !paused) {
        paused = true; readCompleted(); await resumed;
      }
      return current;
    };
    try {
      emitAuth(accountA);
      await afterRead;
      await authenticate(host, accountB);
      assert.equal(contextOf(host).language, "ar");
      if (returnToAccountA) {
        remoteProfiles.set(accountA, { user_id: accountA, display_name: "New A hydration", preferences: { language: "ar" } });
        await authenticate(host, accountA);
        assert.equal(contextOf(host).language, "ar");
      }
      resumeRead();
      // Drain the resumed async read and its immediate publication continuation.
      await new Promise(resolve => setImmediate(resolve)); host.flush();
      assert.equal(contextOf(host).userId, returnToAccountA ? accountA : accountB);
      assert.equal(contextOf(host).language, "ar", "old remote English snapshot cannot replace the active preference");
      assert.equal(root.lang, "ar"); assert.equal(root.dir, "rtl");
      assert.equal((await db.profiles.get(accountB)).profile.language, "ar");
      if (returnToAccountA) assert.equal((await db.profiles.get(accountA)).profile.language, "ar");
    } finally { resumeRead(); db.profiles.get = originalGet; }
  });
}

test("invalid language patches reject without changing the owned persisted preference", async () => {
  const host = mountProvider(); await authenticate(host, accountA);
  const before = await db.profiles.get(accountA);
  await assert.rejects(contextOf(host).updateProfile({ language: "fr" }), /profile field is invalid/);
  assert.deepEqual(await db.profiles.get(accountA), before);
  assert.equal(contextOf(host).language, "ar");
});
