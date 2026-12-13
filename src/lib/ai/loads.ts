import type { Exercise, UserProfile } from "./schemas";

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

export function isEligibleExercise(profile: UserProfile, exercise: Exercise): boolean {
  if (exercise.contraindications.some((tag) => profile.injuries.includes(tag))) return false;
  if (profile.experience === "beginner" && exercise.difficulty === "advanced") return false;
  if (profile.family_role === "youth") {
    return exercise.load_review_status !== "requires_calibration"
      && exercise.difficulty === "beginner" && exercise.load_unit === "added_kg"
      && exercise.bodyweight_multiplier_male === 0 && exercise.bodyweight_multiplier_female === 0;
  }
  return !(profile.age >= 65 || profile.family_role === "senior") || exercise.difficulty !== "advanced";
}

export function maximumRpe(profile: UserProfile): number {
  if (profile.family_role === "youth") return 6;
  if (profile.experience === "beginner" || profile.age >= 65 || profile.family_role === "senior" || profile.injuries.length || profile.conditions.length) return 7;
  return 9;
}
