import assert from "node:assert/strict";
import { test } from "node:test";
import {
  aggregateNutrition, applyNutritionOperation, calculateNutrition, calculateRecipe, createFoodSnapshot,
  createRecipeSnapshot, dayInTimeZone, equalNutritionJson, normalizeNutritionDocument,
  nutritionOperationAcceptedResultSchema, nutritionOperationSchema, nutritionQuantitySchema, summarizeDay,
  unknownNutritionFacts, zeroNutritionFacts,
  type FoodDocument, type MealDocument, type NutritionOperation, type RecipeDocument,
} from "./index";

const owner = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
const foodId = "20000000-0000-4000-8000-000000000001";
const mealId = "30000000-0000-4000-8000-000000000001";
const recipeId = "40000000-0000-4000-8000-000000000001";
const entryId = "50000000-0000-4000-8000-000000000001";
const opId = "60000000-0000-4000-8000-000000000001";
const now = "2026-12-22T10:00:00.000Z";
function food(overrides: Partial<FoodDocument> = {}): FoodDocument {
  return { schemaVersion: 1, id: foodId, ownerUserId: owner, kind: "food", createdAt: now, updatedAt: now,
    name: { en: "Explicit test label", ar: "بيانات اختبار" }, category: "test", description: null,
    nutrition: { basis: { value: 100, unit: "g" }, facts: { calories: 125, proteinG: 10, carbohydrateG: 15, fatG: 2.5, fiberG: null } },
    conversions: [], gramsPerMilliliter: null, source: { kind: "label", reference: "Test fixture only, no real nutrition claim" }, quality: "label", imageRef: null,
    ...overrides };
}
function meal(overrides: Partial<MealDocument> = {}): MealDocument {
  const snapshot = createFoodSnapshot(food());
  return { schemaVersion: 1, id: mealId, ownerUserId: owner, kind: "meal", createdAt: now, updatedAt: now,
    occurredAt: now, timeZone: "Africa/Cairo", category: "breakfast", notes: null,
    entries: [{ id: entryId, quantity: { value: 50, unit: "g" }, snapshot, nutrition: calculateNutrition(snapshot, { value: 50, unit: "g" }) }], ...overrides };
}
function recipe(overrides: Partial<RecipeDocument> = {}): RecipeDocument {
  return { ...food(), id: recipeId, kind: "recipe", composition: "recipe", yield: { value: 200, unit: "g" }, servingCount: 2,
    ingredients: [{ id: entryId, quantity: { value: 200, unit: "g" }, snapshot: createFoodSnapshot(food()) }], ...overrides };
}
const op = (document: FoodDocument | MealDocument | RecipeDocument, expectedRevision: number | null = null): NutritionOperation => ({
  schemaVersion: 1, operationId: opId, ownerUserId: document.ownerUserId, entityId: document.id, entityType: document.kind,
  expectedRevision, createdAt: document.updatedAt, type: "nutrition.put", payload: { document },
});

test("mass and volume factors support fractional quantities without cross-dimension assumptions", () => {
  const snapshot = createFoodSnapshot(food());
  assert.equal(calculateNutrition(snapshot, { value: 0.125, unit: "kg" }).calories, 156.25);
  assert.throws(() => calculateNutrition(snapshot, { value: 100, unit: "ml" }), /No explicit conversion/);
  const liquid = createFoodSnapshot(food({ nutrition: { basis: { value: 100, unit: "ml" }, facts: food().nutrition.facts } }));
  assert.equal(calculateNutrition(liquid, { value: 0.5, unit: "l" }).calories, 625);
  assert.throws(() => calculateNutrition(liquid, { value: 1, unit: "g" }), /No explicit conversion/);
});
test("food-specific density and serving mappings are explicit and deterministic", () => {
  const snapshot = createFoodSnapshot(food({ gramsPerMilliliter: 0.8,
    conversions: [{ unit: "serving", label: "Label serving", quantity: { value: 25, unit: "g" } },
      { unit: "piece", label: "Label piece", quantity: { value: 10, unit: "g" } },
      { unit: "custom:spoon", label: "Measured spoon", quantity: { value: 5, unit: "ml" } }] }));
  assert.equal(calculateNutrition(snapshot, { value: 100, unit: "ml" }).calories, 100);
  assert.equal(calculateNutrition(snapshot, { value: 0.5, unit: "serving" }).calories, 15.625);
  assert.equal(calculateNutrition(snapshot, { value: 2.5, unit: "piece" }).proteinG, 2.5);
  assert.equal(calculateNutrition(snapshot, { value: 1, unit: "custom:spoon" }).calories, 5);
});
test("per-serving basis can scale without inventing the serving's mass", () => {
  const snapshot = createFoodSnapshot(food({ nutrition: { ...food().nutrition, basis: { value: 1, unit: "serving" } } }));
  assert.equal(calculateNutrition(snapshot, { value: 0.5, unit: "serving" }).calories, 62.5);
  assert.throws(() => calculateNutrition(snapshot, { value: 100, unit: "g" }), /No explicit conversion/);
});
test("unknown values remain null while explicit zero remains known", () => {
  const snapshot = createFoodSnapshot(food({ nutrition: { basis: { value: 100, unit: "g" }, facts: { ...unknownNutritionFacts(), calories: 0 } } }));
  assert.deepEqual(calculateNutrition(snapshot, { value: 25, unit: "g" }), { ...unknownNutritionFacts(), calories: 0 });
  const total = aggregateNutrition([calculateNutrition(snapshot, { value: 25, unit: "g" }), zeroNutritionFacts()]);
  assert.equal(total.facts.calories, 0); assert.equal(total.facts.proteinG, null); assert.equal(total.missing.proteinG, 1);
  assert.equal(total.knownSubtotal.proteinG, 0); assert.equal(total.complete, false);
});
test("invalid quantities, excessive decimals, unsupported units and duplicate mappings fail", () => {
  for (const value of [-1, 0, Infinity, NaN, 0.0001, 1_000_000_001]) assert.equal(nutritionQuantitySchema.safeParse({ value, unit: "g" }).success, false);
  assert.equal(nutritionQuantitySchema.safeParse({ value: 1, unit: "cup" }).success, false);
  assert.throws(() => createFoodSnapshot(food({ conversions: [
    { unit: "serving", label: "One", quantity: { value: 2, unit: "g" } }, { unit: "serving", label: "Two", quantity: { value: 4, unit: "ml" } },
  ] })), /exactly one conversion/);
});
test("decimal calculation uses one rounding boundary and exact milli-unit accumulation", () => {
  const snapshot = createFoodSnapshot(food({ nutrition: { basis: { value: 3, unit: "g" }, facts: { ...zeroNutritionFacts(), calories: 1 } } }));
  assert.equal(calculateNutrition(snapshot, { value: 1, unit: "g" }).calories, 0.333);
  assert.equal(calculateNutrition(snapshot, { value: 2, unit: "g" }).calories, 0.667);
  assert.equal(aggregateNutrition(Array.from({ length: 1_000 }, () => ({ ...zeroNutritionFacts(), calories: 0.1 }))).facts.calories, 100);
  assert.throws(() => calculateNutrition(createFoodSnapshot(food({ nutrition: { basis: { value: 0.001, unit: "g" }, facts: { ...zeroNutritionFacts(), calories: 1_000_000_000 } } })), { value: 1_000_000_000, unit: "kg" }), /numeric range/);
});
test("recipe calculations expose incomplete metrics and derive facts from ingredient snapshots", () => {
  const value = recipe(); const derived = normalizeNutritionDocument(value) as RecipeDocument;
  assert.equal(derived.nutrition.basis.value, 200); assert.equal(derived.nutrition.facts.calories, 250);
  assert.equal(derived.nutrition.facts.fiberG, null); assert.equal(calculateRecipe(value).complete, false);
  assert.equal(calculateNutrition(createRecipeSnapshot(value), { value: 50, unit: "g" }).calories, 62.5);
  assert.equal(calculateNutrition(createRecipeSnapshot(value), { value: 0.5, unit: "serving" }).calories, 62.5);
  assert.equal(derived.source.kind, "recipe"); assert.equal(derived.quality, "derived");
  const forged = recipe({ nutrition: { basis: { value: 1, unit: "serving" }, facts: zeroNutritionFacts() } });
  assert.equal((normalizeNutritionDocument(forged) as RecipeDocument).nutrition.facts.calories, 250);
  const thirds = createRecipeSnapshot(recipe({ servingCount: 3 }));
  assert.equal(calculateNutrition(thirds, { value: 1, unit: "serving" }).calories, 83.333);
  assert.throws(() => createRecipeSnapshot(recipe({ yield: { value: 2, unit: "serving" }, servingCount: 3 })), /disagree/);
});
test("recipe and catalog edits cannot rewrite copied historical snapshots", () => {
  const source = food(); const original = createFoodSnapshot(source); source.nutrition.facts.calories = 999;
  assert.equal(original.nutrition.facts.calories, 125);
  const composite = recipe({ composition: "composite" }); const oldRecipe = createRecipeSnapshot(composite);
  composite.ingredients[0].quantity.value = 400;
  assert.equal(calculateNutrition(oldRecipe, { value: 200, unit: "g" }).calories, 250);
  assert.equal(createRecipeSnapshot(composite).nutrition.facts.calories, 500);
});
test("meal create/edit/add/remove and arbitrary explicit categories use CAS revisions", () => {
  const initial = applyNutritionOperation(null, op(meal())); assert.equal(initial.revision, 1);
  const document = structuredClone(initial.document) as MealDocument;
  document.category = "After evening shift"; document.entries[0].quantity.value = 75;
  document.entries[0].nutrition.calories = 0;
  const changed = applyNutritionOperation(initial, op(document, 1));
  assert.equal(changed.revision, 2); assert.equal((changed.document as MealDocument).entries[0].nutrition.calories, 93.75);
  assert.equal((changed.document as MealDocument).category, "After evening shift");
  assert.throws(() => applyNutritionOperation(changed, op(document, 1)), /another device/);
  document.entries.push({ ...structuredClone(document.entries[0]), id: "50000000-0000-4000-8000-000000000002" });
  const added = applyNutritionOperation(changed, op(document, 2)); assert.equal((added.document as MealDocument).entries.length, 2);
  document.entries = []; const removed = applyNutritionOperation(added, op(document, 3));
  assert.equal((removed.document as MealDocument).entries.length, 0);
});
test("existing entry snapshots are immutable across quantity and metadata edits", () => {
  const initial = applyNutritionOperation(null, op(meal())); const changed = structuredClone(initial.document) as MealDocument;
  changed.entries[0].snapshot.nutrition.facts.calories = 200;
  assert.throws(() => applyNutritionOperation(initial, op(changed, 1)), /Historical entry snapshots are immutable/);
});
test("historical meal remains readable when source catalog is absent or updated", () => {
  const logged = meal(); const snapshot = structuredClone(logged.entries[0].snapshot);
  assert.equal(summarizeDay([logged], "2026-12-22", "Africa/Cairo").facts.calories, 62.5);
  assert.deepEqual(logged.entries[0].snapshot, snapshot);
});
test("daily summaries honor timezone midnight and DST boundaries", () => {
  assert.equal(dayInTimeZone("2026-12-21T22:30:00.000Z", "Africa/Cairo"), "2026-12-22");
  assert.equal(dayInTimeZone("2026-03-08T06:59:00.000Z", "America/New_York"), "2026-03-08");
  assert.equal(dayInTimeZone("2026-03-08T07:01:00.000Z", "America/New_York"), "2026-03-08");
  const meals = [meal({ occurredAt: "2026-12-21T22:30:00.000Z" }), meal({ id: "30000000-0000-4000-8000-000000000002", occurredAt: "2026-12-22T22:30:00.000Z" })];
  assert.equal(summarizeDay(meals, "2026-12-22", "Africa/Cairo").entryCount, 1);
  assert.equal(summarizeDay(meals, "2026-12-22", "UTC").entryCount, 1);
  assert.throws(() => summarizeDay(meals, "2026-02-30", "UTC")); assert.throws(() => summarizeDay(meals, "2026-12-22", "Invalid/Zone"));
  assert.throws(() => dayInTimeZone("2026-12-22T12:30:00", "UTC"), /UTC offset/);
  assert.throws(() => dayInTimeZone("2026-02-30T12:30:00Z", "UTC"), /valid instant/);
});
test("owner isolation rejects cross-account snapshots and mixed-owner aggregation", () => {
  const cross = meal(); cross.entries[0].snapshot.ownerUserId = other;
  assert.throws(() => normalizeNutritionDocument(cross), /another account/);
  const initial = applyNutritionOperation(null, op(meal()));
  assert.throws(() => applyNutritionOperation(initial, { ...op(meal(), 1), ownerUserId: other, payload: { document: meal({ ownerUserId: other, entries: [] }) } }), /does not belong/);
  assert.throws(() => summarizeDay([meal(), meal({ ownerUserId: other, entries: [] })], "2026-12-22", "UTC"), /explicit owner/);
  assert.equal(summarizeDay([meal(), meal({ ownerUserId: other, entries: [] })], "2026-12-22", "UTC", owner).entryCount, 1);
});
test("strict command and receipt contracts prevent identity, revision and extra-field substitution", () => {
  const command = op(food()); const state = applyNutritionOperation(null, command);
  assert.equal(nutritionOperationSchema.safeParse({ ...command, materializedState: state }).success, false);
  const accepted = { ok: true, protocolVersion: 1, operation: command, state, receipt: {
    receiptId: opId, operationId: opId, entityId: foodId, entityType: "food", ownerUserId: owner,
    revisionBefore: null, resultingRevision: 1, processedAt: now,
  } };
  assert.equal(nutritionOperationAcceptedResultSchema.safeParse(accepted).success, true);
  assert.equal(nutritionOperationAcceptedResultSchema.safeParse({ ...accepted, receipt: { ...accepted.receipt, entityId: mealId } }).success, false);
  assert.equal(nutritionOperationAcceptedResultSchema.safeParse({ ...accepted, receipt: { ...accepted.receipt, resultingRevision: 2 } }).success, false);
  assert.equal(nutritionOperationAcceptedResultSchema.safeParse({ ...accepted, receipt: { ...accepted.receipt, receiptId: "70000000-0000-4000-8000-000000000001" } }).success, false);
  assert.equal(equalNutritionJson({ a: 1, b: [2, 3] }, { b: [2, 3], a: 1 }), true);
});
test("nutrition goals have no default targets or inferred provenance", () => {
  const goals = { schemaVersion: 1, id: owner, ownerUserId: owner, kind: "goals", createdAt: now, updatedAt: now,
    targets: unknownNutritionFacts(), provenance: { source: "user_reported", recordedOn: null } };
  assert.deepEqual(normalizeNutritionDocument(goals), goals);
  assert.throws(() => normalizeNutritionDocument({ ...goals, provenance: { source: "system_suggested", recordedOn: null } }));
});

test("nutrition timestamps share the canonical four-digit UTC contract without rewriting commands", () => {
  for (const value of ["0001-01-01T00:00:00.000Z", now, "9999-12-31T23:59:59.999Z"]) {
    const document = food({ createdAt: value, updatedAt: value });
    assert.equal(normalizeNutritionDocument(document).updatedAt, value);
    assert.deepEqual(nutritionOperationSchema.parse(op(document)), op(document));
    assert.equal(dayInTimeZone(value, "UTC"), value.slice(0, 10));
  }
  assert.equal(dayInTimeZone("2026-12-22T12:00:00+02:00", "UTC"), "2026-12-22");
  for (const value of ["+010000-01-01T00:00:00.000Z", "-000001-01-01T00:00:00.000Z",
    "0000-01-01T00:00:00.000Z", "2026-02-30T12:00:00.000Z", "2026-12-22T12:00:00.000",
    "2026-12-22T12:00:00.000+02:00", "2026-12-22T10:00:00Z"]) {
    assert.throws(() => normalizeNutritionDocument(food({ createdAt: value, updatedAt: value })), /canonical UTC instant/, value);
    assert.equal(nutritionOperationSchema.safeParse(op(food({ createdAt: value, updatedAt: value }))).success, false, value);
    assert.throws(() => normalizeNutritionDocument(meal({ occurredAt: value })), /canonical UTC instant/, value);
    const historical = meal(); historical.entries[0].snapshot.capturedAt = value;
    assert.throws(() => normalizeNutritionDocument(historical), /canonical UTC instant/, value);
  }
});

test("daily summaries ignore unsupported timestamp rows but still reject valid-day corruption", () => {
  const valid = meal();
  for (const occurredAt of ["+010000-01-01T00:00:00.000Z", "0000-01-01T00:00:00.000Z",
    "2026-02-30T12:00:00.000Z", "2026-12-22T10:00:00.000", "2026-12-22T12:00:00+02:00"]) {
    const invalid = meal({ id: "30000000-0000-4000-8000-000000000002", occurredAt });
    const summary = summarizeDay([invalid, valid], "2026-12-22", "UTC", owner);
    assert.equal(summary.entryCount, 1, occurredAt);
    assert.equal(summary.facts.calories, 62.5, occurredAt);
    assert.deepEqual(summary.meals, [valid]);
    assert.throws(() => normalizeNutritionDocument(invalid), /canonical UTC instant/);
  }
  const corrupt = meal(); corrupt.entries[0].quantity.value = -1;
  assert.throws(() => summarizeDay([valid, corrupt], "2026-12-22", "UTC", owner), /invalid|positive|greater|>=0|>= 0/i);
  // A supported UTC instant projected beyond the civil-date range cannot match
  // a supported requested day, nor can a BC year be mistaken for AD year 1.
  assert.equal(summarizeDay([meal({ occurredAt: "0001-01-01T00:00:00.000Z" })], "0001-01-01", "Etc/GMT+1").entryCount, 0);
  assert.equal(summarizeDay([meal({ occurredAt: "9999-12-31T23:59:59.999Z" }), valid], "2026-12-22", "Etc/GMT-1").entryCount, 1);
});

test("canonical timestamp comparisons preserve chronological creation, update and meal ordering", () => {
  const createdAt = "2026-12-22T09:59:59.999Z";
  const current = applyNutritionOperation(null, op(food({ createdAt, updatedAt: now })));
  assert.throws(() => normalizeNutritionDocument(food({ createdAt: now, updatedAt: createdAt })), /precede/);
  assert.throws(() => applyNutritionOperation(current, op(food({ createdAt, updatedAt: createdAt }), 1)), /backwards/);
  const later = "2026-12-22T10:00:00.001Z";
  assert.equal(applyNutritionOperation(current, op(food({ createdAt, updatedAt: later }), 1)).updated_at, later);
  const earlierMeal = meal({ occurredAt: createdAt });
  const laterMeal = meal({ id: "30000000-0000-4000-8000-000000000002", occurredAt: later });
  assert.deepEqual(summarizeDay([laterMeal, earlierMeal], "2026-12-22", "UTC").meals.map(value => value.occurredAt), [createdAt, later]);
});
