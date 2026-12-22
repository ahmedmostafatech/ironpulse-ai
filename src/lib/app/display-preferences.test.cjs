// Run: node --test src/lib/app/display-preferences.test.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "display-preferences.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

function browser(saved, { blocked = false, missingMeta = false } = {}) {
  const writes = [];
  const root = {
    lang: "ar", dir: "rtl",
    dataset: new Proxy({ theme: "dark", senior: "false" }, {
      set(target, key, value) {
        writes.push([key, value]);
        target[key] = value;
        return true;
      },
    }),
  };
  const meta = {
    content: "#171A16",
    setAttribute(name, value) {
      assert.equal(name, "content");
      this.content = value;
    },
  };
  const context = vm.createContext({
    exports: {},
    localStorage: {
      getItem(key) {
        assert.equal(key, "ironpulse-display");
        if (blocked) throw new Error("Storage access denied");
        return saved;
      },
      setItem(key, value) {
        assert.equal(key, "ironpulse-display");
        if (blocked) throw new Error("Storage access denied");
        saved = value;
      },
    },
    document: {
      documentElement: root,
      querySelector(selector) {
        assert.equal(selector, 'meta[name="theme-color"]');
        return missingMeta ? null : meta;
      },
    },
  });
  vm.runInContext(compiled, context, { filename: "display-preferences.ts" });
  return {
    api: context.exports, root, meta, writes,
    bootstrap() { vm.runInContext(context.exports.displayPreferenceScript, context); },
    state() {
      return { language: root.lang, direction: root.dir, theme: root.dataset.theme,
        senior: root.dataset.senior, color: meta.content };
    },
  };
}

const colors = {
  dark: { false: "#171a16", true: "#11140f" },
  light: { false: "#171a16", true: "#11140f" },
};
const preferenceCases = [
  ["first visit", null, "dark", false],
  ["empty storage", "", "dark", false],
  ["malformed JSON", "{broken", "dark", false],
  ["JSON null", "null", "dark", false],
  ["JSON array", '[{"theme":"light"}]', "dark", false],
  ["JSON string", '"light"', "dark", false],
  ["JSON number", "12", "dark", false],
  ["empty object", "{}", "dark", false],
  ["invalid theme", '{"theme":"sepia"}', "dark", false],
  ["invalid language", '{"language":"fr"}', "dark", false],
  ["explicit English", '{"language":"en"}', "dark", false, "en"],
  ["explicit Arabic", '{"language":"ar"}', "dark", false, "ar"],
  ["English senior", '{"language":"en","senior_mode":true}', "dark", true, "en"],
  ["nonboolean senior", '{"theme":"light","senior_mode":"true"}', "dark", false],
  ["light", '{"theme":"light"}', "dark", false],
  ["dark", '{"theme":"dark"}', "dark", false],
  ["light senior", '{"theme":"light","senior_mode":true}', "dark", true],
  ["dark senior", '{"theme":"dark","senior_mode":true}', "dark", true],
  ["senior without theme", '{"senior_mode":true}', "dark", true],
  ["invalid theme with senior", '{"theme":[],"senior_mode":true}', "dark", true],
];

test("bootstrap and hydrated preferences agree for saved, absent, and malformed storage", () => {
  for (const [label, saved, theme, senior, language = "ar"] of preferenceCases) {
    const page = browser(saved);
    page.bootstrap();
    const expected = { language, direction: language === "ar" ? "rtl" : "ltr", theme, senior: String(senior), color: colors[theme][senior] };
    assert.deepEqual(page.state(), expected, label);
    const preferences = page.api.publicPreferences();
    assert.deepEqual(JSON.parse(JSON.stringify(preferences)), {
      language, theme, senior_mode: senior,
    }, label);

    // React's first preference publication must keep the prepaint appearance.
    page.writes.length = 0;
    page.api.applyDisplayPreferences(preferences);
    assert.deepEqual(page.state(), expected, label);
    assert.ok(page.writes.every(([key, value]) =>
      value === (key === "theme" ? theme : String(senior))), label);
  }
});

test("blocked storage keeps Arabic dark defaults usable before and after hydration", () => {
  const page = browser(null, { blocked: true });
  assert.doesNotThrow(() => page.bootstrap());
  const before = page.state();
  const preferences = page.api.publicPreferences();
  assert.doesNotThrow(() => page.api.applyDisplayPreferences(preferences));
  assert.deepEqual(page.state(), before);
  assert.deepEqual(before, {
    language: "ar", direction: "rtl", theme: "dark", senior: "false", color: "#171a16",
  });
});

test("legacy light preferences stay dark while Senior Mode updates immediately", () => {
  const page = browser(null, { blocked: true });
  page.bootstrap();
  for (const [theme, senior] of [["light", false], ["light", true], ["dark", true], ["dark", false]]) {
    page.api.applyDisplayPreferences({ language: "ar", theme, senior_mode: senior });
    assert.deepEqual(page.state(), {
      language: "ar", direction: "rtl", theme: "dark", senior: String(senior), color: colors[theme][senior],
    });
  }
});

test("bootstrap and live application work without a theme-color meta element", () => {
  const page = browser('{"theme":"light","senior_mode":true}', { missingMeta: true });
  assert.doesNotThrow(() => page.bootstrap());
  assert.equal(page.root.dataset.theme, "dark");
  assert.equal(page.root.dataset.senior, "true");
  assert.doesNotThrow(() => page.api.applyDisplayPreferences({
    language: "ar", theme: "dark", senior_mode: false,
  }));
  assert.equal(page.root.dataset.theme, "dark");
  assert.equal(page.root.dataset.senior, "false");
});

test("live application sets language direction along with appearance", () => {
  const page = browser(null);
  page.api.applyDisplayPreferences({ language: "en", theme: "light", senior_mode: false });
  assert.equal(page.root.lang, "en");
  assert.equal(page.root.dir, "ltr");
  page.api.applyDisplayPreferences({ language: "ar", theme: "light", senior_mode: false });
  assert.equal(page.root.lang, "ar");
  assert.equal(page.root.dir, "rtl");
});

test("saving public preferences persists only validated display fields and reloads in the same language", () => {
  const page = browser(null);
  for (const language of ["en", "ar"]) {
    page.api.savePublicPreferences({ language, theme: "light", senior_mode: true,
      user_id: "private-owner", display_name: "Private profile", medical_notes: "private" });
    const saved = JSON.parse(JSON.stringify(page.api.publicPreferences()));
    assert.deepEqual(saved, { language, theme: "dark", senior_mode: true });
    page.bootstrap();
    assert.equal(page.root.lang, language);
    assert.equal(page.root.dir, language === "en" ? "ltr" : "rtl");
  }
  assert.doesNotThrow(() => browser(null, { blocked: true }).api.savePublicPreferences({ language: "en", theme: "dark", senior_mode: false }));
});
