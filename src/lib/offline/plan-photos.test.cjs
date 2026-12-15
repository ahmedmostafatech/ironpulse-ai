// node src/lib/offline/plan-photos.test.cjs
const assert = require("node:assert/strict");
require("tsx/cjs/api").register({ tsconfig: "tsconfig.json" });
const catalog = require("../../data/exercises-index.json");
const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const sample = catalog.filter(row => row.image_urls.length === 2).slice(0, 15);
const days = [0, 5, 10].map(start => ({
  exercises: sample.slice(start, start + 5).map(row => ({ exercise_slug: row.slug })),
}));
days[0].exercises.push({ name_en: sample[0].name_en }, { exercise_slug: "unknown", image_urls: ["/images/example.jpg"] });
const current = { user_id: owner, status: "active", plan: { days } };
let result = current;
const browserPath = require.resolve("../supabase/browser.ts");
const query = {
  select() { return this; },
  eq(key, value) { assert.equal(value, key === "user_id" ? owner : "active"); return this; },
  order(key, opts) { assert.equal(key, "created_at"); assert.equal(opts.ascending, false); return this; },
  limit(n) { assert.equal(n, 1); return this; },
  async abortSignal() { return { data: [result] }; },
};
require.cache[browserPath] = { id: browserPath, filename: browserPath, loaded: true, exports: {
  createClient: () => ({ from(table) { assert.equal(table, "workout_plans"); return query; } }),
} };
const { planPhotoPaths, savePlanPhotos } = require("./plan-photos.ts");
const { setOfflineOwner } = require("./sync-engine.ts");
const expected = sample.flatMap(item => item.image_urls);
const cached = new Set();
const requests = [];
let busy = 0;
globalThis.window = globalThis;
Object.defineProperty(globalThis, "navigator", { value: { onLine: true, serviceWorker: { controller: { postMessage() {} } } } });
globalThis.caches = { open: async name => {
  assert.equal(name, "ironpulse-media-v10");
  return { match: async path => cached.has(path) };
} };
globalThis.fetch = async path => {
  requests.push(path);
  assert.ok(++busy <= 4);
  await new Promise(resolve => setTimeout(resolve, 1));
  busy--;
  if (requests.length > expected.length || path !== expected[1]) cached.add(path);
  return { ok: true };
};

async function run() {
  assert.deepEqual(planPhotoPaths(current.plan), expected);
  assert.deepEqual(planPhotoPaths({ days: [{ exercises: catalog }] }), []);
  assert.deepEqual(planPhotoPaths({ days: [{ exercises: [{ name_en: sample[0].name_en }] }] }), sample[0].image_urls);
  assert.deepEqual(planPhotoPaths({ days: [{ exercises: [{ exercise_slug: catalog.find(row => !row.image_urls.length).slug }] }] }), []);
  setOfflineOwner(owner);
  await assert.rejects(savePlanPhotos(other));
  for (result of [undefined, { ...current, status: "archived" }, { ...current, user_id: other }]) {
    assert.equal(await savePlanPhotos(owner), "empty");
  }
  assert.equal(requests.length, 0);
  result = current;
  assert.equal(await savePlanPhotos(owner), "partial");
  assert.deepEqual(requests, expected);
  assert.equal(await savePlanPhotos(owner), "ready");
  assert.equal(await savePlanPhotos(owner), "ready");
  assert.deepEqual(requests, [...expected, expected[1]]);
  console.log("PASS: only active owner plan photos, 15 distinct exercises, 30 JPEGs, retry missing entries only");
}
run().catch(error => { console.error(error); process.exitCode = 1; });
