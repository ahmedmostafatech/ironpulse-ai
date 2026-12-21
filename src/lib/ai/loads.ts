import type { Exercise, UserProfile } from "./schemas";
import { evaluateExerciseEligibility, type TrainingUserContext } from "@/domains/training";
import { trainingContextFromAiProfile, trainingExerciseFromCatalog } from "@/application/training/adapters";

export interface StartingLoad {
  starting_weight_kg: number;
  load_unit: Exercise["load_unit"];
  load_status: "heuristic_estimate" | "bodyweight_only" | "requires_calibration";
}

/** Unvalidated product heuristic, not a strength prediction or a safe-load guarantee. */
export function estimateStartingLoad(profile: UserProfile, exercise: Exercise): StartingLoad {
  const base = { starting_weight_kg: 0, load_unit: exercise.load_unit };
  if (profile.red_flags.length || profile.conditions.length || profile.injuries.length) {
    return { ...base, load_status: "requires_calibration" };
  }
  // Imported catalog coefficients are placeholders until a movement is reviewed.
  // Zero must not silently become clearance for a loaded bar or an advanced hold.
  if (exercise.load_review_status === "requires_calibration") {
    return { ...base, load_status: "requires_calibration" };
  }
  if (exercise.load_unit === "assistance_kg" || exercise.equipment.some((e) => /machine|cable|landmine|trap.bar|smith/i.test(e))) {
    return { ...base, load_status: "requires_calibration" };
  }
  if (profile.family_role === "youth" || profile.age < 18) {
    // Zero means no external resistance; external-load-only exercises are filtered out.
    return { ...base, load_status: "bodyweight_only" };
  }
  const multiplier = profile.sex_for_load_estimate === "male" ? exercise.bodyweight_multiplier_male
    : profile.sex_for_load_estimate === "female" ? exercise.bodyweight_multiplier_female
      : Math.min(exercise.bodyweight_multiplier_male, exercise.bodyweight_multiplier_female);
  if (multiplier === 0) return { ...base, load_status: "bodyweight_only" };
  const ageFactor = profile.age >= 65 || profile.family_role === "senior" ? 0.7 : 1;
  const experienceFactor = profile.experience === "intermediate" ? 1.1 : 1;
  const candidate = profile.weight_kg * multiplier * ageFactor * experienceFactor;
  const rounded = Math.floor((candidate + 1e-10) / exercise.load_increment_kg) * exercise.load_increment_kg;
  return { ...base, starting_weight_kg: Number(rounded.toFixed(3)), load_status: rounded > 0 ? "heuristic_estimate" : "requires_calibration" };
}

export function userProfileForTrainingContext(profile: UserProfile, context: TrainingUserContext): {
  profile: UserProfile;
  requiresCalibration: boolean;
} {
  const age = context.age.status === "known" ? context.age : null;
  const role = context.familyRole.status === "known" ? context.familyRole : null;
  const experience = context.experience.status === "known" ? context.experience : null;
  const constraints = context.constraints.status === "known" ? context.constraints : null;
  const activeConstraints = constraints?.value.filter(item => item.status !== "resolved") ?? [];
  return {
    profile: {
      ...profile,
      age: age?.value.years ?? profile.age,
      family_role: role?.value ?? profile.family_role,
      experience: experience?.value === "beginner" ? "beginner" : experience ? "intermediate" : profile.experience,
      injuries: constraints ? [] : profile.injuries,
      conditions: constraints ? activeConstraints.map(item => item.code ?? item.description) : profile.conditions,
    },
    requiresCalibration: [age, role, experience, constraints].some(field =>
      field === null || field.provenance.source !== "user_reported"),
  };
}

/** Uses the same saved context as eligibility, requiring calibration for unknown or legacy facts. */
export function estimateStartingLoadForContext(profile: UserProfile, exercise: Exercise, context: TrainingUserContext): StartingLoad {
  const contextual = userProfileForTrainingContext(profile, context);
  const load = estimateStartingLoad(contextual.profile, exercise);
  return contextual.requiresCalibration
    ? { ...load, starting_weight_kg: 0, load_status: "requires_calibration" }
    : load;
}

export function isEligibleExercise(profile: UserProfile, exercise: Exercise): boolean {
  const normalized = trainingExerciseFromCatalog(exercise);
  // Older AI contracts may proceed through review-needed catalog/profile metadata;
  // only deterministic blockers reject a candidate, matching plan generation.
  return evaluateExerciseEligibility(normalized, trainingContextFromAiProfile(profile)).decision !== "ineligible";
}

export function maximumRpe(profile: UserProfile): number {
  if (profile.family_role === "youth") return 6;
  if (profile.experience === "beginner" || profile.age >= 65 || profile.family_role === "senior" || profile.injuries.length || profile.conditions.length) return 7;
  return 9;
}
