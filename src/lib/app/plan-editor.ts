import { z } from "zod";
import type { PlanInput } from "@/app/api/ai/_lib/schemas";
import type { AppProfile } from "./types";
import { catalog, catalogExercise, eligibleForProfile, startingLoad } from "./plan-generation";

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
    metrics: { age, height_cm, weight_kg, experience: "beginner", sex: "unspecified" },
    goal, family_role, injuries, medical_notes, days_per_week, language, session_minutes: 45, equipment: [],
  };
}

export function editorLimits(input: PlanInput) {
  const youth = input.family_role === "youth" || input.metrics.age < 18;
  return {
    youth, maxWeight: youth ? 0 : 500, maxReps: youth ? 15 : 50,
    maxSets: youth || input.family_role === "senior" || input.metrics.age >= 65 || input.injuries.includes("high_blood_pressure") ? 3 : 8,
  };
}

export function exerciseDetails(exercise: PlannedExercise) {
  return catalogExercise({ slug: exercise.exercise_slug ?? exercise.exercise_id, name_en: exercise.name_en });
}

export function eligibleCatalog(input: PlanInput) {
  return catalog.filter((entry) => eligibleForProfile(input, entry));
}

export function alternatives(eligible: typeof catalog, day: PlannedExercise[], current: PlannedExercise) {
  const primary = current.primary_muscle ?? exerciseDetails(current)?.primary_muscle ?? current.target_muscles?.[0];
  const used = new Set(day.map((entry) => exerciseDetails(entry)?.slug ?? entry.exercise_id));
  return eligible.filter((entry) => entry.primary_muscle.toLowerCase() === primary?.toLowerCase() && !used.has(entry.slug));
}

export function swapExercise(input: PlanInput, original: PlannedExercise, replacement: typeof catalog[number]): PlannedExercise {
  const load = startingLoad(input, replacement);
  const sameUnit = (original.rep_unit ?? "repetitions") === load.rep_unit;
  const timed = load.rep_unit === "seconds" && input.family_role !== "youth";
  return {
    ...load, exercise_id: replacement.slug, name_en: replacement.name_en, name_ar: replacement.name_ar,
    primary_muscle: replacement.primary_muscle, target_muscles: [replacement.primary_muscle, ...replacement.secondary_muscles],
    contraindications: replacement.contraindications, notes: "",
    sets: original.sets, rest_seconds: original.rest_seconds,
    reps_min: sameUnit ? original.reps_min : timed ? 20 : 8,
    reps_max: sameUnit ? original.reps_max : timed ? 30 : 12,
  };
}
