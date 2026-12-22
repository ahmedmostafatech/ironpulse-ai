import {
  NutritionError, foodSnapshotSchema, nutritionDaySchema, nutritionDocumentSchema, nutritionFactsSchema,
  nutritionMetrics, nutritionOperationSchema, nutritionQuantitySchema, nutritionStateSchema,
  type FoodDocument, type FoodSnapshot, type MealDocument, type NutritionDocument,
  type NutritionFacts, type NutritionMetric, type NutritionOperation, type NutritionQuantity,
  type NutritionState, type RecipeDocument,
} from "./contracts";
import { timeZoneSchema } from "../profile/profile";
import { canonicalInstantSchema, instantSchema } from "../../core/contracts";

const SCALE = BigInt(1_000);
const MAX = BigInt(1_000_000_000) * SCALE;
type Fraction = Readonly<{ n: bigint; d: bigint }>;
const fraction = (value: number): Fraction => {
  const [mantissa, exponent = "0"] = value.toString().toLowerCase().split("e");
  const places = (mantissa.split(".")[1]?.length ?? 0) - Number(exponent);
  return places >= 0 ? { n: BigInt(mantissa.replace(".", "")), d: BigInt(10) ** BigInt(places) }
    : { n: BigInt(mantissa.replace(".", "")) * BigInt(10) ** BigInt(-places), d: BigInt(1) };
};
const multiply = (a: Fraction, b: Fraction): Fraction => ({ n: a.n * b.n, d: a.d * b.d });
const divide = (a: Fraction, b: Fraction): Fraction => {
  if (b.n === BigInt(0)) throw new NutritionError("invalid_input", "Division by zero is not a valid nutrition calculation.");
  return { n: a.n * b.d, d: a.d * b.n };
};
const integer = (value: number): Fraction => ({ n: BigInt(value), d: BigInt(1) });
function roundedMilli(value: Fraction): bigint {
  const scaled = value.n * SCALE;
  const result = scaled / value.d + ((scaled % value.d) * BigInt(2) >= value.d ? BigInt(1) : BigInt(0));
  if (result < BigInt(0) || result > MAX) throw new NutritionError("overflow", "Nutrition calculation exceeds the supported numeric range.");
  return result;
}
const fromMilli = (value: bigint): number => {
  if (value < BigInt(0) || value > MAX) throw new NutritionError("overflow", "Nutrition total exceeds the supported numeric range.");
  return Number(value) / 1_000;
};
export const unknownNutritionFacts = (): NutritionFacts => ({ calories: null, proteinG: null, carbohydrateG: null, fatG: null, fiberG: null });
export const zeroNutritionFacts = (): NutritionFacts => ({ calories: 0, proteinG: 0, carbohydrateG: 0, fatG: 0, fiberG: 0 });

type CanonicalQuantity = Readonly<{ dimension: string; amount: Fraction }>;
function canonicalQuantity(input: NutritionQuantity, food: FoodSnapshot): CanonicalQuantity {
  const quantity = nutritionQuantitySchema.parse(input);
  if (quantity.unit === "g" || quantity.unit === "kg") return { dimension: "mass", amount: multiply(fraction(quantity.value), integer(quantity.unit === "kg" ? 1_000 : 1)) };
  if (quantity.unit === "ml" || quantity.unit === "l") return { dimension: "volume", amount: multiply(fraction(quantity.value), integer(quantity.unit === "l" ? 1_000 : 1)) };
  const conversion = food.conversions.find(item => item.unit === quantity.unit);
  if (conversion) return { dimension: conversion.quantity.unit === "g" ? "mass" : "volume", amount: multiply(fraction(quantity.value), fraction(conversion.quantity.value)) };
  // An explicitly specified per-serving/piece basis can be scaled in the same
  // unit even when its mass is unknown. It cannot bridge to another dimension.
  return { dimension: quantity.unit, amount: fraction(quantity.value) };
}

/** Explicit food density is the only mass/volume bridge. No water assumption. */
export function quantityRatio(snapshotInput: FoodSnapshot, quantity: NutritionQuantity): Fraction {
  const snapshot = foodSnapshotSchema.parse(snapshotInput);
  nutritionQuantitySchema.parse(quantity);
  if (snapshot.sourceKind === "recipe" && snapshot.servingCount !== null && quantity.unit === "serving") return divide(fraction(quantity.value), fraction(snapshot.servingCount));
  const input = canonicalQuantity(quantity, snapshot);
  const basis = canonicalQuantity(snapshot.nutrition.basis, snapshot);
  if (input.dimension === basis.dimension) return divide(input.amount, basis.amount);
  if (snapshot.gramsPerMilliliter !== null && (input.dimension === "mass" || input.dimension === "volume") && (basis.dimension === "mass" || basis.dimension === "volume")) {
    const toMass = (value: CanonicalQuantity): Fraction => value.dimension === "volume" ? multiply(value.amount, fraction(snapshot.gramsPerMilliliter!)) : value.amount;
    return divide(toMass(input), toMass(basis));
  }
  throw new NutritionError("invalid_conversion", `No explicit conversion exists between ${quantity.unit} and ${snapshot.nutrition.basis.unit}.`);
}

/** Exact decimal multiplication followed by one half-up rounding to 0.001. */
export function calculateNutrition(snapshotInput: FoodSnapshot, quantity: NutritionQuantity): NutritionFacts {
  const snapshot = foodSnapshotSchema.parse(snapshotInput);
  const ratio = quantityRatio(snapshot, quantity);
  return Object.fromEntries(nutritionMetrics.map(metric => [metric,
    snapshot.nutrition.facts[metric] === null ? null : fromMilli(roundedMilli(multiply(fraction(snapshot.nutrition.facts[metric]!), ratio))),
  ])) as NutritionFacts;
}

export interface NutritionCalculation {
  readonly facts: NutritionFacts;
  readonly knownSubtotal: NutritionFacts;
  readonly missing: Readonly<Record<NutritionMetric, number>>;
  readonly complete: boolean;
  readonly entryCount: number;
}

/** A null component keeps that metric's total unknown; known subtotals are separate. */
export function aggregateNutrition(inputs: readonly NutritionFacts[]): NutritionCalculation {
  const facts = zeroNutritionFacts(); const knownSubtotal = zeroNutritionFacts();
  const missing = Object.fromEntries(nutritionMetrics.map(metric => [metric, 0])) as Record<NutritionMetric, number>;
  for (const input of inputs) {
    const checked = nutritionFactsSchema.parse(input);
    for (const metric of nutritionMetrics) {
      if (checked[metric] === null) missing[metric]++;
      else knownSubtotal[metric] = fromMilli(roundedMilli(fraction(knownSubtotal[metric]!)) + roundedMilli(fraction(checked[metric]!)));
    }
  }
  for (const metric of nutritionMetrics) facts[metric] = missing[metric] ? null : knownSubtotal[metric];
  return { facts, knownSubtotal, missing, complete: nutritionMetrics.every(metric => missing[metric] === 0), entryCount: inputs.length };
}

export function calculateRecipe(recipe: RecipeDocument): NutritionCalculation {
  return aggregateNutrition(recipe.ingredients.map(ingredient => calculateNutrition(ingredient.snapshot, ingredient.quantity)));
}

function snapshotOf(food: FoodDocument | RecipeDocument): FoodSnapshot {
  return foodSnapshotSchema.parse({
    schemaVersion: 1, sourceId: food.id, ownerUserId: food.ownerUserId, sourceKind: food.kind,
    name: structuredClone(food.name), nutrition: structuredClone(food.nutrition), conversions: structuredClone(food.conversions),
    gramsPerMilliliter: food.gramsPerMilliliter, source: structuredClone(food.source), quality: food.quality, capturedAt: food.updatedAt,
    servingCount: food.kind === "recipe" ? food.servingCount : null,
  });
}
/** Copies facts and provenance; no retained references to an editable catalog item. */
export function createFoodSnapshot(food: FoodDocument): FoodSnapshot {
  const checked = normalizeNutritionDocument(food);
  if (checked.kind !== "food") throw new NutritionError("invalid_input", "A food document is required.");
  return snapshotOf(checked);
}
export function createRecipeSnapshot(recipe: RecipeDocument): FoodSnapshot {
  const checked = normalizeNutritionDocument(recipe);
  if (checked.kind !== "recipe") throw new NutritionError("invalid_input", "A recipe document is required.");
  return snapshotOf(checked);
}

/** All persisted totals are derived here. Caller-supplied meal/recipe totals have no authority. */
export function normalizeNutritionDocument(input: unknown): NutritionDocument {
  const parsed = nutritionDocumentSchema.safeParse(input);
  if (!parsed.success) throw new NutritionError("invalid_input", parsed.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`).join("; "));
  const document = parsed.data;
  if (document.updatedAt < document.createdAt) throw new NutritionError("invalid_input", "Updated time must not precede creation time.");
  if (document.kind === "recipe") {
    if (document.ingredients.some(item => item.snapshot.ownerUserId !== document.ownerUserId)) throw new NutritionError("ownership", "Recipe ingredients belong to another account.");
    const calculation = calculateRecipe(document);
    if (document.yield.unit === "serving" && document.servingCount !== null && document.yield.value !== document.servingCount) throw new NutritionError("invalid_input", "Recipe yield and serving count disagree.");
    if (document.servingCount !== null && document.conversions.some(conversion => conversion.unit === "serving")) throw new NutritionError("invalid_input", "Use recipe serving count or an explicit serving conversion, not both.");
    const normalized: RecipeDocument = { ...document, nutrition: { basis: structuredClone(document.yield), facts: calculation.facts }, source: { kind: "recipe", reference: null }, quality: "derived" };
    // Validate the recipe serving configuration even before someone logs it.
    const snapshot = snapshotOf(normalized);
    quantityRatio(snapshot, document.yield);
    return normalized;
  }
  if (document.kind === "meal") {
    if (document.entries.some(item => item.snapshot.ownerUserId !== document.ownerUserId)) throw new NutritionError("ownership", "Meal entries belong to another account.");
    return { ...document, entries: document.entries.map(entry => ({ ...entry, nutrition: calculateNutrition(entry.snapshot, entry.quantity) })) };
  }
  if (document.kind === "goals") {
    const targets = nutritionFactsSchema.safeParse(document.targets);
    if (!targets.success) throw new NutritionError("invalid_input", "Nutrition goals must use nonnegative values with at most three decimal places.");
  }
  return document;
}

export function equalNutritionJson(a: unknown, b: unknown): boolean {
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, canonical(item)])) : value;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}
export const equalJson = equalNutritionJson;

/** Pure optimistic/server transition; storage owns duplicate delivery and receipts. */
export function applyNutritionOperation(currentInput: NutritionState | null, operationInput: NutritionOperation): NutritionState {
  const parsed = nutritionOperationSchema.safeParse(operationInput);
  if (!parsed.success) throw new NutritionError("invalid_input", parsed.error.message);
  const operation = parsed.data;
  const current = currentInput === null ? null : nutritionStateSchema.parse(currentInput);
  if (current && (current.owner_user_id !== operation.ownerUserId || current.id !== operation.entityId || current.entity_type !== operation.entityType)) throw new NutritionError("ownership", "Nutrition identity does not belong to this account.");
  if ((current?.revision ?? null) !== operation.expectedRevision) throw new NutritionError("conflict", "The nutrition record changed on another device.");
  if (current?.revision === Number.MAX_SAFE_INTEGER) throw new NutritionError("overflow", "Nutrition revision is exhausted.");
  const document = normalizeNutritionDocument(operation.payload.document);
  if (current && (document.createdAt !== current.document.createdAt || document.updatedAt < current.document.updatedAt)) throw new NutritionError("invalid_input", "Creation time is immutable and updates cannot move backwards.");
  if (current?.document.kind === "meal" && document.kind === "meal") {
    for (const entry of document.entries) {
      const previous = current.document.entries.find(item => item.id === entry.id);
      if (previous && !equalNutritionJson(previous.snapshot, entry.snapshot)) throw new NutritionError("historical_snapshot", "Historical entry snapshots are immutable. Add a new entry to explicitly replace a food.");
    }
  }
  return { id: operation.entityId, owner_user_id: operation.ownerUserId, entity_type: operation.entityType,
    revision: (current?.revision ?? 0) + 1, document, updated_at: document.updatedAt };
}

/** Explicit viewer timezone defines calendar-day membership, including DST. */
export function dayInTimeZone(timestamp: string, zone: string): string {
  timeZoneSchema.parse(zone);
  const checked = instantSchema.safeParse(timestamp);
  if (!checked.success) throw new NutritionError("invalid_input", "Meal time must be a valid instant with an explicit UTC offset.");
  const instant = new Date(checked.data);
  if (!Number.isFinite(instant.valueOf())) throw new NutritionError("invalid_input", "Meal time is invalid.");
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", era: "short" }).formatToParts(instant);
  const part = (type: string) => parts.find(value => value.type === type)?.value;
  const year = part("era") === "BC" ? String(1 - Number(part("year"))) : part("year")!;
  return `${year.padStart(4, "0")}-${part("month")}-${part("day")}`;
}

export interface DailyNutritionSummary extends NutritionCalculation {
  readonly day: string;
  readonly timeZone: string;
  readonly meals: readonly MealDocument[];
}
export function summarizeDay(meals: readonly MealDocument[], day: string, zone: string, ownerUserId?: string): DailyNutritionSummary {
  nutritionDaySchema.parse(day); timeZoneSchema.parse(zone);
  const owners = new Set(meals.map(meal => meal.ownerUserId));
  if (!ownerUserId && owners.size > 1) throw new NutritionError("ownership", "A daily summary must have one explicit owner.");
  // Unsupported legacy/imported timestamps have no valid day membership. All
  // other data on a matching day still passes strict normalization below.
  const relevant = meals.filter(meal => (!ownerUserId || meal.ownerUserId === ownerUserId)
      && canonicalInstantSchema.safeParse(meal.occurredAt).success && dayInTimeZone(meal.occurredAt, zone) === day)
    .map(meal => normalizeNutritionDocument(meal) as MealDocument).sort((left, right) => left.occurredAt.localeCompare(right.occurredAt));
  return { ...aggregateNutrition(relevant.flatMap(meal => meal.entries.map(entry => entry.nutrition))), day, timeZone: zone, meals: relevant };
}
