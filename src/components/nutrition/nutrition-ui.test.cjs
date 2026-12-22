// Server rendering exercises the real React components and deterministic domain.
// Only the app session, live-query boundary, and browser service are replaced.
const assert = require("node:assert/strict");
const { test, beforeEach } = require("node:test");
require("tsx/cjs/api").register({ tsconfig: "tsconfig.json" });
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
globalThis.React = React;
require.extensions[".css"] = () => {};
let language = "en";
const owner = "10000000-0000-4000-8000-000000000001";
let currentUser = owner;
let ready = true;
let records = [];
let queryMode = "nutrition";
let queryResult;
let queryCallback;
const dbBoundary = {};
const day = new Date().toISOString().slice(0, 10);
const appPath = require.resolve("../app/AppProvider.tsx");
require.cache[appPath] = { id: appPath, filename: appPath, loaded: true, exports: {
  useApp: () => ({ userId: currentUser, ready, language, t: (en, ar) => language === "ar" ? ar : en }),
} };
const liveQueryPath = require.resolve("dexie-react-hooks");
require.cache[liveQueryPath] = { id: liveQueryPath, filename: liveQueryPath, loaded: true, exports: {
  useLiveQuery: callback => {
    queryCallback = callback;
    return queryMode === "nutrition" ? { owner: currentUser, day, records, queue: [], tracker: undefined, error: false } : queryResult;
  },
} };
for (const file of ["../../lib/offline/db.ts", "../../application/nutrition/service.ts"]) {
  const filePath = require.resolve(file);
  require.cache[filePath] = { id: filePath, filename: filePath, loaded: true, exports: { db: dbBoundary } };
}
const syncPath = require.resolve("../../lib/offline/sync.ts");
require.cache[syncPath] = { id: syncPath, filename: syncPath, loaded: true, exports: {
  getOfflineOwner: () => currentUser, getOfflineAuthGeneration: () => 1,
} };
const { NutritionSpace } = require("./NutritionSpace.tsx");
const { GoalsEditor } = require("./GoalsEditor.tsx");
const { FoodEditor } = require("./FoodEditor.tsx");
const { MealEditor } = require("./MealEditor.tsx");
const { RecipeEditor } = require("./RecipeEditor.tsx");
const { DashboardNutritionCard } = require("./DashboardNutritionCard.tsx");
const { createFoodSnapshot, calculateNutrition, applyNutritionOperation, unknownNutritionFacts, summarizeDay } = require("../../domains/nutrition/index.ts");
const render = (component, props = {}) => renderToStaticMarkup(React.createElement(component, props));
const noAction = async () => {};
const editorProps = { onSave: noAction, onCancel: noAction };
function fixtureMeal() {
  const now = `${day}T12:00:00.000Z`;
  const food = { schemaVersion: 1, id: "20000000-0000-4000-8000-000000000001", ownerUserId: owner, kind: "food", createdAt: now, updatedAt: now,
    name: { en: "Historical label food", ar: "صنف من الملصق القديم" }, category: "test", description: null,
    nutrition: { basis: { value: 100, unit: "g" }, facts: { calories: 125, proteinG: 10, carbohydrateG: 15, fatG: 2.5, fiberG: null } },
    conversions: [], gramsPerMilliliter: null, source: { kind: "label", reference: "Original package <test>" }, quality: "label", imageRef: null };
  const snapshot = createFoodSnapshot(food);
  const meal = { schemaVersion: 1, id: "30000000-0000-4000-8000-000000000001", ownerUserId: owner, kind: "meal", createdAt: now, updatedAt: now,
    occurredAt: now, timeZone: "UTC", category: "After night shift", notes: null,
    entries: [{ id: "50000000-0000-4000-8000-000000000001", quantity: { value: 50, unit: "g" }, snapshot, nutrition: calculateNutrition(snapshot, { value: 50, unit: "g" }) }] };
  food.nutrition.facts.calories = 999;
  const state = applyNutritionOperation(null, { schemaVersion: 1, operationId: "60000000-0000-4000-8000-000000000001", ownerUserId: owner, entityId: meal.id,
    entityType: "meal", expectedRevision: null, createdAt: now, type: "nutrition.put", payload: { document: meal } });
  return { ...state, remote_revision: 1, sync_state: "synced" };
}

beforeEach(() => { language = "en"; currentUser = owner; ready = true; records = []; queryMode = "nutrition"; queryResult = undefined; });

test("nutrition overview renders an empty day with zero intake and unset goals", () => {
  const html = render(NutritionSpace);
  assert.match(html, /No meals logged for this day/);
  assert.equal((html.match(/Your target/g) ?? []).length, 5);
  assert.equal((html.match(/Not set/g) ?? []).length, 5);
  assert.equal((html.match(/class="nutrition-value"><bdi>0<\/bdi>/g) ?? []).length, 5);
  assert.doesNotMatch(html, /<bdi>(?:2000|2100)<\/bdi>|weight loss/i);
});
test("overview renders persisted historical snapshots and incomplete facts rather than current catalog values", () => {
  records = [fixtureMeal()]; const html = render(NutritionSpace);
  assert.match(html, /After night shift/); assert.match(html, /Historical label food/);
  assert.match(html, /<bdi>62\.5<\/bdi>/); assert.match(html, /Some nutrition values are missing/);
  assert.match(html, /Known subtotal: 0; 1 missing/); assert.match(html, /Original package &lt;test&gt;/);
  assert.doesNotMatch(html, /999|<test>/);
});
test("unread or failed nutrition storage never appears as an empty zero-intake day", () => {
  queryMode = "override"; queryResult = undefined;
  const loading = render(NutritionSpace);
  assert.match(loading, /Reading saved records/);
  assert.doesNotMatch(loading, /No meals logged|Known values complete|class="nutrition-value"><bdi>0<\/bdi>/);
  queryResult = { owner, day, records: [], tracker: undefined, queue: [], error: true };
  const failed = render(NutritionSpace);
  assert.match(failed, /Local storage could not be opened/);
  assert.doesNotMatch(failed, /No meals logged|Known values complete|class="nutrition-value"><bdi>0<\/bdi>/);
  assert.equal((failed.match(/class="nutrition-value"><bdi>Unknown<\/bdi>/g) ?? []).length, 5);
});
test("Arabic overview retains translated empty state and explicit unset goals", () => {
  language = "ar"; const html = render(NutritionSpace);
  assert.match(html, /مفيش وجبات مسجلة لليوم ده/); assert.match(html, /أكلك، في سجلك/);
  assert.equal((html.match(/مش محدد/g) ?? []).length, 5);
});
test("Arabic historical view uses snapshot localized names and saved source", () => {
  language = "ar"; records = [fixtureMeal()]; const html = render(NutritionSpace);
  assert.match(html, /صنف من الملصق القديم/); assert.match(html, /المصدر وقت التسجيل/); assert.match(html, /<bdi>62\.5<\/bdi>/);
});
test("account gating renders loading or login without leaking existing history", () => {
  records = [fixtureMeal()]; ready = false;
  assert.match(render(NutritionSpace), /Opening your nutrition space/);
  ready = true; currentUser = null; const html = render(NutritionSpace);
  assert.match(html, /Sign in to keep your food records separate/); assert.match(html, /href="\/login\?next=\/nutrition"/);
  assert.doesNotMatch(html, /Historical label food|62\.5/);
});
test("goal editor starts with unknown targets and distinguishes plan estimates", () => {
  const html = render(GoalsEditor, editorProps);
  const numbers = html.match(/<input[^>]*type="number"[^>]*>/g) ?? [];
  assert.equal(numbers.length, 5); assert.ok(numbers.every(input => input.includes('value=""')));
  assert.match(html, /Blank means no target/); assert.match(html, /Plan estimates are kept separate/);
  const now = `${day}T12:00:00.000Z`;
  const existing = { schemaVersion: 1, id: owner, ownerUserId: owner, kind: "goals", createdAt: now, updatedAt: now,
    targets: { ...unknownNutritionFacts(), proteinG: 80 }, provenance: { source: "user_reported", recordedOn: null } };
  assert.match(render(GoalsEditor, { ...editorProps, existing }), /value="80"/);
});
test("custom food editor keeps missing facts blank and requests basis and provenance", () => {
  const html = render(FoodEditor, editorProps);
  assert.match(html, /Nutrition measurement basis/); assert.match(html, /Leave missing facts blank/);
  assert.match(html, /Package label/); assert.match(html, /Source details/); assert.match(html, /A milliliter is never assumed to be a gram/);
  assert.equal((html.match(/placeholder="Unknown"/g) ?? []).length, 5);
});
test("meal and recipe forms expose real confirmation, timezone and ingredient controls", () => {
  const meal = render(MealEditor, { ...editorProps, day, timeZone: "Africa/Cairo", catalog: [] });
  assert.match(meal, /Meal timezone \(IANA\)/); assert.match(meal, /value="Africa\/Cairo"/);
  assert.match(meal, /Confirm and save meal/); assert.match(meal, /An empty meal records no intake/);
  const recipe = render(RecipeEditor, { ...editorProps, catalog: [] });
  assert.match(recipe, /Total recipe yield/); assert.match(recipe, /Number of servings, if known/);
  assert.match(recipe, /Add at least one ingredient/); assert.match(recipe, /disabled="">Save recipe/);
});
test("dashboard nutrition isolates storage failures and keeps the food log reachable", async () => {
  queryMode = "override"; queryResult = undefined;
  render(DashboardNutritionCard, { day });
  dbBoundary.nutrition_records = { where: () => ({ equals: () => ({ toArray: async () => { throw new Error("Storage unavailable"); } }) }) };
  queryResult = await queryCallback();
  assert.equal(queryResult.error, true);
  const html = render(DashboardNutritionCard, { day });
  assert.match(html, /Nutrition records could not be read/); assert.match(html, /Your training remains available/);
  assert.match(html, /href="\/nutrition"/); assert.doesNotMatch(html, /0 \/|Log your meals to see intake/);
});
test("dashboard nutrition distinguishes loading, persisted incomplete totals and stale account data", () => {
  queryMode = "override"; queryResult = undefined;
  assert.match(render(DashboardNutritionCard, { day }), /Reading your food log/);
  queryResult = { ownerUserId: owner, day, error: false, summary: summarizeDay([fixtureMeal().document], day, "Africa/Cairo", owner), goals: null };
  const loaded = render(DashboardNutritionCard, { day });
  assert.match(loaded, /62\.5 \/ — kcal/); assert.match(loaded, /Some logged foods have missing nutrition values/);
  queryResult = { ...queryResult, ownerUserId: "10000000-0000-4000-8000-000000000002" };
  const stale = render(DashboardNutritionCard, { day });
  assert.match(stale, /Reading your food log/); assert.doesNotMatch(stale, /62\.5/);
});
