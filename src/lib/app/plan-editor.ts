import { z } from "zod";
import { defaultPlanValidationPolicy, findExerciseSubstitutions, validateTrainingPlan, type ExerciseSubstitutionResult, type TrainingUserContext } from "@/domains/training";
import { trainingContextFromLegacyAppProfile, trainingContextFromPlanInput, trainingContextFromStoredPlan, trainingPlanFromEditable } from "@/application/training/adapters";
import type { PlanInput } from "@/app/api/ai/_lib/schemas";
import type { AppProfile } from "./types";
import { catalog, catalogExercise, startingLoad, trainingCatalog } from "./plan-generation";

// Preserve citations, coaching notes and other metadata that the editor does not modify.
const exerciseSchema = z.object({
  exercise_id: z.string().min(1), exercise_slug: z.string().optional(),
  name_en: z.string().min(1), name_ar: z.string().optional(),
  primary_muscle: z.string().optional(), target_muscles: z.array(z.string()).optional(),
  rep_unit: z.enum(["repetitions", "seconds"]).optional(),
  load_unit: z.string().optional(), load_status: z.string().optional(),
  sets: z.number().int().min(1).max(8),
  reps_min: z.number().int().min(1).max(50), reps_max: z.number().int().min(1).max(50),
  starting_weight_kg: z.number().min(0).max(500),
  rest_seconds: z.number().int().min(15).max(300),
}).passthrough().refine((exercise) => exercise.reps_min <= exercise.reps_max);

export const editablePlan = z.object({
  days: z.array(z.object({
    day: z.number().int().min(1).max(7), name: z.string(),
    exercises: z.array(exerciseSchema).min(1).max(12),
  }).passthrough()).min(1).max(7),
  nutrition: z.object({
    calories: z.number().nullable(), protein_g: z.number().nullable(), note: z.string(),
  }).passthrough().optional(),
}).passthrough();

export const draftResponse = z.object({
  id: z.string().uuid(), title: z.string(), goal: z.string(),
  status: z.literal("draft"), created_at: z.string(), plan: editablePlan,
});

export type EditablePlan = z.infer<typeof editablePlan>;
export type PlannedExercise = z.infer<typeof exerciseSchema>;

export function planPreferences(profile: AppProfile): PlanInput {
  const { age, height_cm, weight_kg, goal, family_role, injuries, medical_notes, days_per_week, language } = profile;
  return {
    metrics: { age, height_cm, weight_kg, sex: "unspecified" },
    goal, family_role, injuries, medical_notes, days_per_week, language,
  };
}

export function planContext(plan: unknown, explicitInput?: PlanInput, legacyProfile?: AppProfile): TrainingUserContext {
  const stored = trainingContextFromStoredPlan(plan);
  const hasStoredContext = !!plan && typeof plan === "object" && !Array.isArray(plan)
    && !!(plan as Record<string, unknown>).profile && typeof (plan as Record<string, unknown>).profile === "object"
    && !!((plan as { profile?: Record<string, unknown> }).profile?.training_context);
  if (hasStoredContext) return stored;
  if (explicitInput) return trainingContextFromPlanInput(explicitInput);
  return legacyProfile ? trainingContextFromLegacyAppProfile(legacyProfile) : stored;
}

export function editorLimits(context: TrainingUserContext) {
  const age = context.age.status === "known" ? context.age.value.years : null;
  const role = context.familyRole.status === "known" ? context.familyRole.value : null;
  const experience = context.experience.status === "known" ? context.experience.value : null;
  const hasHighBloodPressure = context.constraints.status === "known" && context.constraints.value.some(constraint =>
    constraint.status !== "resolved" && constraint.kind === "health_restriction"
    && constraint.code?.trim().toLowerCase().replace(/[\s-]+/g, "_") === "high_blood_pressure");
  const youth = role === "youth" || (age !== null && age < 18);
  const senior = role === "senior" || (age !== null && age >= 65);
  return {
    youth,
    minReps: youth ? defaultPlanValidationPolicy.youth.minRepetitions
      : senior ? defaultPlanValidationPolicy.senior.minRepetitions
        : experience === "beginner" ? defaultPlanValidationPolicy.experience.beginnerMinRepetitions
          : defaultPlanValidationPolicy.repetitions.min,
    maxWeight: youth ? 0 : 500,
    maxReps: youth ? defaultPlanValidationPolicy.youth.maxRepetitions : defaultPlanValidationPolicy.repetitions.max,
    maxSets: hasHighBloodPressure ? defaultPlanValidationPolicy.highBloodPressure.maxSetsPerExercise
      : youth ? defaultPlanValidationPolicy.youth.maxSetsPerExercise
      : senior ? defaultPlanValidationPolicy.senior.maxSetsPerExercise
        : defaultPlanValidationPolicy.sets.max,
  };
}

export function exerciseDetails(exercise: PlannedExercise) {
  return catalogExercise({ slug: exercise.exercise_slug ?? exercise.exercise_id, name_en: exercise.name_en });
}

export function alternatives(context: TrainingUserContext, day: readonly PlannedExercise[], current: PlannedExercise): ExerciseSubstitutionResult {
  const original = exerciseDetails(current);
  const alreadyUsed = day.filter(entry => entry !== current).flatMap(entry => {
    const details = exerciseDetails(entry);
    return [details?.slug ?? entry.exercise_slug ?? entry.exercise_id];
  });
  return original
    ? findExerciseSubstitutions(original.slug, trainingCatalog, context, { excludeExerciseIds: alreadyUsed })
    : { recommended: [], requiresReview: [], excludedIneligibleCount: 0, reasonCodes: ["original_not_found"] };
}

export function catalogEntry(slug: string) {
  return catalog.find(entry => entry.slug === slug);
}

export function validateEditablePlan(plan: EditablePlan, context: TrainingUserContext) {
  return validateTrainingPlan(trainingPlanFromEditable(plan), trainingCatalog, context);
}

export function swapExercise(input: PlanInput, context: TrainingUserContext, original: PlannedExercise, replacement: typeof catalog[number]): PlannedExercise {
  const load = startingLoad(input, replacement, context);
  const sameUnit = (original.rep_unit ?? "repetitions") === load.rep_unit;
  const role = context.familyRole.status === "known" ? context.familyRole.value : input.family_role;
  const timed = load.rep_unit === "seconds" && role !== "youth";
  return {
    ...load, exercise_id: replacement.slug, exercise_slug: replacement.slug, name_en: replacement.name_en, name_ar: replacement.name_ar,
    primary_muscle: replacement.primary_muscle, target_muscles: [replacement.primary_muscle, ...replacement.secondary_muscles],
    contraindications: replacement.contraindications, notes: "",
    sets: original.sets, rest_seconds: original.rest_seconds,
    reps_min: sameUnit ? original.reps_min : timed ? 20 : 8,
    reps_max: sameUnit ? original.reps_max : timed ? 30 : 12,
  };
}
