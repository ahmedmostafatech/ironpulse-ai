import catalogData from "@/data/exercises-full.json";
import { estimateStartingLoad, isEligibleExercise, maximumRpe } from "@/lib/ai/loads";
import { exerciseSchema, injuryTagSchema, type UserProfile } from "@/lib/ai/schemas";
import type { PlanInput } from "@/app/api/ai/_lib/schemas";

export const catalog = exerciseSchema.array().parse(catalogData);
const normalized = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const bySlug = new Map(catalog.map((entry) => [entry.slug, entry]));
const byName = new Map(catalog.map((entry) => [normalized(entry.name_en), entry]));

export function loadProfile(input: PlanInput): UserProfile {
  const injuries = input.injuries.flatMap((tag) => {
    const parsed = injuryTagSchema.safeParse(tag);
    return parsed.success ? [parsed.data] : [];
  });
  const conditions = input.injuries.filter((tag) => !injuryTagSchema.safeParse(tag).success);
  if (input.medical_notes) conditions.push(input.medical_notes);
  return {
    age: input.metrics.age,
    height_cm: input.metrics.height_cm,
    weight_kg: input.metrics.weight_kg,
    sex_for_load_estimate: input.metrics.sex ?? "unspecified",
    goal: input.goal === "muscle_gain" ? "hypertrophy" : input.goal === "strength" ? "strength" : "general_fitness",
    days_per_week: input.days_per_week,
    experience: input.metrics.experience === "beginner" ? "beginner" : "intermediate",
    family_role: input.family_role,
    injuries,
    conditions,
    red_flags: [],
    language: input.language,
  };
}

export function catalogExercise(exercise: { slug?: string; name_en: string }) {
  return bySlug.get(exercise.slug ?? "") ?? byName.get(normalized(exercise.name_en));
}

// Use the same screening criteria for model candidates and inline replacements.
export function eligibleForProfile(input: PlanInput, exercise: {
  slug?: string; name_en: string; difficulty: string; contraindications: string[]; equipment: string[];
}) {
  if (input.metrics.experience === "beginner" && exercise.difficulty !== "beginner") return false;
  if (input.metrics.experience === "intermediate" && exercise.difficulty === "advanced") return false;
  if (input.equipment.length > 0 && exercise.equipment.some((required) =>
    !["bodyweight", "none"].includes(required.toLowerCase())
    && !input.equipment.some((available) => available.toLowerCase() === required.toLowerCase()))) return false;
  const injuryText = input.injuries.join(" ").toLowerCase().replace(/[_-]/g, " ");
  if (exercise.contraindications.some((restriction) => {
    const terms = restriction.toLowerCase().split(/[\s,;/_-]+/)
      .filter((term) => term.length > 2 && !["pain", "injury", "limitations", "lower"].includes(term));
    return terms.some((term) => injuryText.includes(term));
  })) return false;
  const metadata = catalogExercise(exercise);
  const profile = loadProfile(input);
  if (metadata && !isEligibleExercise(profile, metadata)) return false;
  // Youth plans only use catalogued bodyweight movements with known loading metadata.
  if (profile.family_role === "youth" && !metadata) return false;
  if ((input.family_role === "senior" || input.metrics.age >= 65) && exercise.difficulty === "advanced") return false;
  if (input.injuries.includes("high_blood_pressure") && metadata
    && (metadata.rep_unit === "seconds" || /^(anti_|trunk_)/.test(metadata.movement_pattern))) return false;
  return true;
}

export function startingLoad(input: PlanInput, exercise: { slug?: string; name_en: string }) {
  const metadata = catalogExercise(exercise);
  const profile = loadProfile(input);
  const load = metadata ? estimateStartingLoad(profile, metadata) : {
    starting_weight_kg: 0,
    load_unit: "added_kg" as const,
    load_status: "requires_calibration" as const,
  };
  return {
    ...load,
    exercise_slug: metadata?.slug ?? exercise.slug ?? "",
    rep_unit: metadata?.rep_unit ?? "repetitions",
    rpe: maximumRpe(profile),
  };
}

export function nutritionTargets(input: PlanInput) {
  const ar = input.language === "ar";
  if (input.family_role === "youth" || input.injuries.includes("high_blood_pressure") || input.medical_notes) {
    return {
      calories: null,
      protein_g: null,
      note: ar
        ? "لو لسه في سن النمو أو عندك مشكلة صحية، اسأل أخصائي تغذية عن احتياجك. تقدر تسجل أكلك من غير هدف للسعرات."
        : "Set nutrition needs individually with a qualified professional during growth or with a medical condition. Food tracking remains available without a restrictive target.",
    };
  }
  const maintenance = input.metrics.weight_kg * (30 + input.days_per_week * 0.6);
  const adjustment = input.goal === "fat_loss" ? -250 : input.goal === "muscle_gain" ? 200 : 0;
  return {
    calories: Math.round(Math.max(1_600, Math.min(4_500, maintenance + adjustment)) / 50) * 50,
    protein_g: Math.round(Math.min(240, input.metrics.weight_kg * 1.6)),
    note: ar
      ? "الأرقام دي تقديرية على حسب وزنك وحركتك. راجعها لو طاقتك أو وزنك اتغيروا."
      : "An initial estimate from body weight and activity, not a measurement of your needs. Review it as energy, weight and recovery change.",
  };
}
