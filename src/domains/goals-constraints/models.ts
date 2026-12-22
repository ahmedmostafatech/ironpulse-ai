import { z } from "zod";
import { calendarDateSchema, secondsSchema } from "../../core/contracts";

const text = z.string().trim().min(1).max(2_000);
const code = z.string().trim().min(1).max(200);

export const trainingExperienceSchema = z.enum(["beginner", "intermediate", "advanced"]);

// These are inventory keys, not assertions that an exercise is eligible.
export const equipmentKeySchema = z.string().trim().toLowerCase()
  .transform(value => value.replace(/[\s_]+/g, "-"))
  .pipe(z.string().min(1).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/));

const equipmentListSchema = z.array(equipmentKeySchema).max(200)
  .refine(value => new Set(value).size === value.length, "Equipment keys must be unique.");

export const trainingEnvironmentSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("bodyweight_only") }),
  // A gym label never grants unlimited equipment: null means inventory unknown.
  z.strictObject({ kind: z.literal("full_gym"), equipment: equipmentListSchema.nullable() }),
  z.strictObject({ kind: z.literal("home_gym"), equipment: equipmentListSchema.nullable() }),
  z.strictObject({ kind: z.literal("custom"), equipment: equipmentListSchema.refine(value => value.length > 0, "Specify custom equipment.") }),
]);

export const weekdaySchema = z.number().int().min(1).max(7);
export const trainingAvailabilitySchema = z.strictObject({
  daysPerWeek: z.number().int().min(0).max(7).nullable(),
  // ISO weekdays: Monday=1. [] explicitly means no available days.
  weekdays: z.array(weekdaySchema).max(7).nullable(),
  preferredSessionDuration: z.strictObject({
    value: secondsSchema.refine(value => value > 0 && value <= 86_400, "A session duration must be positive and no longer than one day."),
    unit: z.literal("s"),
  }).nullable(),
  schedulingPreference: z.enum(["fixed_days", "flexible"]).nullable(),
}).superRefine((value, context) => {
  if (Object.values(value).every(entry => entry === null)) {
    context.addIssue({ code: "custom", message: "An entirely missing availability must remain unknown." });
  }
  if (value.weekdays && new Set(value.weekdays).size !== value.weekdays.length) {
    context.addIssue({ code: "custom", path: ["weekdays"], message: "Available weekdays must be unique." });
  }
  if (value.daysPerWeek !== null && value.weekdays !== null && value.daysPerWeek > value.weekdays.length) {
    context.addIssue({ code: "custom", path: ["daysPerWeek"], message: "Frequency exceeds the supplied available days." });
  }
  if (value.schedulingPreference === "fixed_days" && value.weekdays === null) {
    context.addIssue({ code: "custom", path: ["weekdays"], message: "Fixed-day scheduling requires explicit weekdays." });
  }
});

export const fitnessGoalSchema = z.enum([
  "muscle_gain", "strength", "fat_loss", "general_fitness", "endurance", "maintenance",
]);
export const goalsSchema = z.array(z.strictObject({
  kind: fitnessGoalSchema,
  priority: z.number().int().min(1).max(6),
})).min(1).max(6).superRefine((goals, context) => {
  if (new Set(goals.map(goal => goal.kind)).size !== goals.length) {
    context.addIssue({ code: "custom", message: "Each goal may be supplied once." });
  }
  if (new Set(goals.map(goal => goal.priority)).size !== goals.length) {
    context.addIssue({ code: "custom", message: "Goal priorities must be distinct." });
  }
});

export const constraintEvidenceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("user_reported") }),
  // A record reference identifies the supplied source, not proof that a clinician
  // or this application verified it. This domain grants no medical clearance.
  z.strictObject({
    kind: z.literal("professional_record"),
    reference: text,
    issuer: code,
    recordedOn: calendarDateSchema,
  }),
]);

const constraintFields = {
  description: text,
  code: code.nullable(),
  affectedArea: code.nullable(),
  status: z.enum(["active", "managed", "resolved", "unspecified"]),
  evidence: constraintEvidenceSchema,
};
export const profileConstraintSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...constraintFields,
    kind: z.enum(["exercise_limitation", "injury", "health_restriction", "other"]),
  }),
  z.strictObject({
    ...constraintFields,
    kind: z.literal("equipment_limitation"),
    excludedEquipment: equipmentListSchema.refine(value => value.length > 0, "Specify excluded equipment."),
  }),
]);
export const constraintsSchema = z.array(profileConstraintSchema).max(100);

export type TrainingExperience = z.infer<typeof trainingExperienceSchema>;
export type TrainingEnvironment = z.infer<typeof trainingEnvironmentSchema>;
export type TrainingAvailability = z.infer<typeof trainingAvailabilitySchema>;
export type FitnessGoal = z.infer<typeof fitnessGoalSchema>;
export type Goals = z.infer<typeof goalsSchema>;
export type ProfileConstraint = z.infer<typeof profileConstraintSchema>;

// Explicit user targets only; null remains unknown. These are representation
// bounds, not recommended dietary targets. Plan suggestions are a separate domain.
const nutritionTarget = z.number().finite().nonnegative().max(1_000_000_000).nullable();
export const nutritionGoalsSchema = z.strictObject({
  targets: z.strictObject({ calories: nutritionTarget, proteinG: nutritionTarget,
    carbohydrateG: nutritionTarget, fatG: nutritionTarget, fiberG: nutritionTarget }),
  provenance: z.strictObject({ source: z.literal("user_reported"), recordedOn: calendarDateSchema.nullable() }),
});
export type NutritionGoals = z.infer<typeof nutritionGoalsSchema>;
