import { z } from "zod";
import { calendarDateSchema } from "../../core/contracts";
import { timeZoneSchema } from "../profile/profile";
import { nutritionGoalsSchema } from "../goals-constraints";

export const nutritionMetrics = ["calories", "proteinG", "carbohydrateG", "fatG", "fiberG"] as const;
export type NutritionMetric = typeof nutritionMetrics[number];

export class NutritionError extends Error {
  constructor(public readonly code: "invalid_input" | "ownership" | "conflict" | "historical_snapshot" | "invalid_conversion" | "overflow", message: string) {
    super(message); this.name = "NutritionError";
  }
}

/** Decimal inputs have at most three places. Integers are milli-units internally. */
export const nutritionNumberSchema = z.number().finite().nonnegative().max(1_000_000_000)
  .refine(value => {
    const [mantissa, exponent = "0"] = value.toString().toLowerCase().split("e");
    return (mantissa.split(".")[1]?.length ?? 0) - Number(exponent) <= 3;
  }, "Use at most three decimal places.");
const positive = nutritionNumberSchema.refine(value => value > 0, "Quantity must be positive.");
const uuid = z.uuid().transform(value => value.toLowerCase());
const instant = z.string().refine(value => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value, "Use a canonical UTC instant.");
const text = z.string().trim().min(1).max(200);
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const nutritionFactsSchema = z.strictObject({
  calories: nutritionNumberSchema.nullable(), proteinG: nutritionNumberSchema.nullable(),
  carbohydrateG: nutritionNumberSchema.nullable(), fatG: nutritionNumberSchema.nullable(), fiberG: nutritionNumberSchema.nullable(),
});
export const nutritionUnitSchema = z.union([z.enum(["g", "kg", "ml", "l", "piece", "serving"]), z.string().regex(/^custom:[\p{L}\p{N}_ -]{1,80}$/u)]);
export const nutritionQuantitySchema = z.strictObject({ value: positive, unit: nutritionUnitSchema });
export const nutritionConversionSchema = z.strictObject({
  unit: z.union([z.enum(["piece", "serving"]), z.string().regex(/^custom:[\p{L}\p{N}_ -]{1,80}$/u)]),
  label: text,
  quantity: z.strictObject({ value: positive, unit: z.enum(["g", "ml"]) }),
});
const conversions = z.array(nutritionConversionSchema).max(50).refine(value => new Set(value.map(item => item.unit)).size === value.length, "Each serving unit needs exactly one conversion.");
export const nutritionSourceSchema = z.strictObject({
  kind: z.enum(["user", "label", "reference", "recipe"]), reference: z.string().trim().min(1).max(2_000).nullable(),
}).superRefine((source, ctx) => {
  if ((source.kind === "label" || source.kind === "reference") && source.reference === null) ctx.addIssue({ code: "custom", message: "Record the label or reference source." });
});
const quality = z.enum(["user_entered", "label", "reference", "derived", "unknown"]);
const name = z.strictObject({ en: text, ar: z.string().trim().min(1).max(200).nullable() });
const nutrition = z.strictObject({ basis: nutritionQuantitySchema, facts: nutritionFactsSchema });
const metadata = { schemaVersion: z.literal(1), id: uuid, ownerUserId: uuid, createdAt: instant, updatedAt: instant };
const foodFields = {
  name, category: text, description: z.string().max(2_000).nullable(), nutrition,
  conversions, gramsPerMilliliter: positive.nullable(), source: nutritionSourceSchema, quality,
  imageRef: z.string().trim().min(1).max(2_000).nullable(),
};
export const foodDocumentSchema = z.strictObject({ ...metadata, kind: z.literal("food"), ...foodFields });
export const foodSnapshotSchema = z.strictObject({
  schemaVersion: z.literal(1), sourceId: uuid, ownerUserId: uuid, sourceKind: z.enum(["food", "recipe"]),
  name, nutrition, conversions, gramsPerMilliliter: positive.nullable(), source: nutritionSourceSchema, quality, capturedAt: instant,
  servingCount: positive.nullable(),
}).superRefine((snapshot, ctx) => {
  if (snapshot.sourceKind === "food" && snapshot.servingCount !== null) ctx.addIssue({ code: "custom", message: "Only recipes have a yield serving count; foods use an explicit serving conversion." });
  if (snapshot.servingCount !== null && snapshot.conversions.some(conversion => conversion.unit === "serving")) ctx.addIssue({ code: "custom", message: "A recipe serving count cannot conflict with a serving conversion." });
  if (snapshot.sourceKind === "recipe" && snapshot.nutrition.basis.unit === "serving" && snapshot.servingCount !== null && snapshot.nutrition.basis.value !== snapshot.servingCount) ctx.addIssue({ code: "custom", message: "Recipe serving basis and serving count disagree." });
});
export const recipeIngredientSchema = z.strictObject({ id: uuid, quantity: nutritionQuantitySchema, snapshot: foodSnapshotSchema });
export const recipeDocumentSchema = z.strictObject({
  ...metadata, kind: z.literal("recipe"), ...foodFields, composition: z.enum(["recipe", "composite"]),
  yield: nutritionQuantitySchema, servingCount: positive.nullable(),
  ingredients: z.array(recipeIngredientSchema).min(1).max(100),
}).superRefine((value, ctx) => {
  if (new Set(value.ingredients.map(item => item.id)).size !== value.ingredients.length) ctx.addIssue({ code: "custom", message: "Ingredient IDs must be unique." });
});
export const mealEntrySchema = z.strictObject({ id: uuid, quantity: nutritionQuantitySchema, snapshot: foodSnapshotSchema, nutrition: nutritionFactsSchema });
export const mealDocumentSchema = z.strictObject({
  ...metadata, kind: z.literal("meal"), occurredAt: instant, timeZone: timeZoneSchema,
  // Built-in labels are breakfast/lunch/dinner/snacks; other explicit labels are custom categories.
  category: text, notes: z.string().max(2_000).nullable(), entries: z.array(mealEntrySchema).max(200),
}).superRefine((value, ctx) => {
  if (new Set(value.entries.map(item => item.id)).size !== value.entries.length) ctx.addIssue({ code: "custom", message: "Entry IDs must be unique." });
});
export const nutritionGoalsDocumentSchema = z.strictObject({ ...metadata, kind: z.literal("goals"), ...nutritionGoalsSchema.shape });
export const nutritionDocumentSchema = z.discriminatedUnion("kind", [foodDocumentSchema, recipeDocumentSchema, mealDocumentSchema, nutritionGoalsDocumentSchema]);
export type NutritionFacts = z.infer<typeof nutritionFactsSchema>;
export type NutritionQuantity = z.infer<typeof nutritionQuantitySchema>;
export type NutritionUnit = z.infer<typeof nutritionUnitSchema>;
export type FoodDocument = z.infer<typeof foodDocumentSchema>;
export type FoodSnapshot = z.infer<typeof foodSnapshotSchema>;
export type RecipeDocument = z.infer<typeof recipeDocumentSchema>;
export type RecipeIngredient = z.infer<typeof recipeIngredientSchema>;
export type MealDocument = z.infer<typeof mealDocumentSchema>;
export type MealEntry = z.infer<typeof mealEntrySchema>;
export type NutritionGoalsDocument = z.infer<typeof nutritionGoalsDocumentSchema>;
export type NutritionDocument = z.infer<typeof nutritionDocumentSchema>;
export type NutritionEntityType = NutritionDocument["kind"];
export const nutritionEntityTypeSchema = z.enum(["food", "recipe", "meal", "goals"]);
export const nutritionOperationSchema = z.strictObject({
  schemaVersion: z.literal(1), operationId: uuid, ownerUserId: uuid, entityId: uuid,
  entityType: nutritionEntityTypeSchema, expectedRevision: revision.nullable(), createdAt: instant,
  type: z.literal("nutrition.put"), payload: z.strictObject({ document: nutritionDocumentSchema }),
}).superRefine((op, ctx) => {
  const doc = op.payload.document;
  if (doc.id !== op.entityId || doc.ownerUserId !== op.ownerUserId || doc.kind !== op.entityType || doc.updatedAt !== op.createdAt) ctx.addIssue({ code: "custom", message: "Operation and document identities or timestamps disagree." });
  if (op.entityType === "goals" && op.entityId !== op.ownerUserId) ctx.addIssue({ code: "custom", message: "Nutrition goals use the owner ID as their stable identity." });
});
export const nutritionCommandSchema = nutritionOperationSchema;
export type NutritionOperation = z.infer<typeof nutritionOperationSchema>;
export type NutritionCommand = NutritionOperation;
export const nutritionStateSchema = z.strictObject({
  id: uuid, owner_user_id: uuid, entity_type: nutritionEntityTypeSchema, revision,
  document: nutritionDocumentSchema, updated_at: instant,
}).superRefine((state, ctx) => {
  if (state.id !== state.document.id || state.owner_user_id !== state.document.ownerUserId || state.entity_type !== state.document.kind || state.updated_at !== state.document.updatedAt) ctx.addIssue({ code: "custom", message: "Record and document identities disagree." });
});
export type NutritionState = z.infer<typeof nutritionStateSchema>;
export const nutritionReceiptSchema = z.strictObject({
  receiptId: uuid, operationId: uuid, entityId: uuid, entityType: nutritionEntityTypeSchema, ownerUserId: uuid,
  revisionBefore: revision.nullable(), resultingRevision: revision, processedAt: instant,
});
export const nutritionOperationAcceptedResultSchema = z.strictObject({
  ok: z.literal(true), protocolVersion: z.literal(1), operation: nutritionOperationSchema,
  state: nutritionStateSchema, receipt: nutritionReceiptSchema,
}).superRefine((value, ctx) => {
  const { operation: op, receipt: r, state: s } = value;
  if (r.receiptId !== op.operationId || r.operationId !== op.operationId || r.entityId !== op.entityId || r.entityType !== op.entityType || r.ownerUserId !== op.ownerUserId || r.revisionBefore !== op.expectedRevision || r.resultingRevision !== (op.expectedRevision === null ? 1 : op.expectedRevision + 1)
    || s.id !== op.entityId || s.owner_user_id !== op.ownerUserId || s.entity_type !== op.entityType || s.revision !== r.resultingRevision) ctx.addIssue({ code: "custom", message: "Nutrition receipt identity or revision mismatch." });
});
export const nutritionAcceptedResultSchema = nutritionOperationAcceptedResultSchema;
export const nutritionConflictResultSchema = z.strictObject({
  ok: z.literal(false), protocolVersion: z.literal(1), error: z.strictObject({ code: z.literal("conflict") }),
  currentRevision: revision.nullable(), state: nutritionStateSchema.nullable(),
}).superRefine((value, ctx) => {
  if (value.currentRevision !== (value.state?.revision ?? null)) ctx.addIssue({ code: "custom", message: "Conflict state and revision disagree." });
});

export const nutritionDaySchema = calendarDateSchema;
