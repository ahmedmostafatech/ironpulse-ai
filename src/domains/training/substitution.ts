import type {
  ExerciseSubstitutionCandidate,
  ExerciseSubstitutionResult,
  SubstitutionRankingFactors,
  TrainingExercise,
  TrainingUserContext,
} from "./contracts";
import { evaluateExerciseEligibility } from "./eligibility";

function compareMetadata(left: TrainingExercise["primaryMuscle"], right: TrainingExercise["primaryMuscle"]): boolean | null {
  if (left.quality === "unknown" || right.quality === "unknown") return null;
  return left.value.trim().toLowerCase() === right.value.trim().toLowerCase();
}

function compareArrayMetadata(left: TrainingExercise["secondaryMuscles"], right: TrainingExercise["secondaryMuscles"]): boolean | null {
  if (left.quality === "unknown" || right.quality === "unknown") return null;
  const a = [...left.value].map(value => value.trim().toLowerCase()).sort();
  const b = [...right.value].map(value => value.trim().toLowerCase()).sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function intentFactors(original: TrainingExercise, candidate: TrainingExercise): SubstitutionRankingFactors {
  const samePrimaryMuscle = compareMetadata(original.primaryMuscle, candidate.primaryMuscle);
  const sameMovementPattern = compareMetadata(original.movementPattern, candidate.movementPattern);
  const sameRole = compareMetadata(original.role, candidate.role);
  const sameCategory = compareMetadata(original.category, candidate.category);
  // Fixed integer weights are an explainable ordering convention, not a safety score.
  const intentPoints = (samePrimaryMuscle === true ? 16 : 0)
    + (sameMovementPattern === true ? 8 : 0)
    + (sameRole === true ? 4 : 0)
    + (sameCategory === true ? 2 : 0);
  return { samePrimaryMuscle, sameMovementPattern, sameRole, sameCategory, intentPoints };
}

function candidateFrom(original: TrainingExercise, exercise: TrainingExercise, context: TrainingUserContext): ExerciseSubstitutionCandidate {
  const eligibility = evaluateExerciseEligibility(exercise, context);
  const factors = intentFactors(original, exercise);
  const reasons: string[] = [];
  const differences: string[] = [];
  for (const [field, value] of [
    ["primary_muscle", factors.samePrimaryMuscle],
    ["movement_pattern", factors.sameMovementPattern],
    ["role", factors.sameRole],
    ["category", factors.sameCategory],
  ] as const) {
    if (value === true) reasons.push(`same_${field}`);
    else if (value === false) differences.push(`different_${field}`);
    else differences.push(`unknown_${field}`);
  }
  return { exercise, eligibility, factors, reasons, differences };
}

function compareCandidates(left: ExerciseSubstitutionCandidate, right: ExerciseSubstitutionCandidate): number {
  if (left.factors.intentPoints !== right.factors.intentPoints) return right.factors.intentPoints - left.factors.intentPoints;
  if (left.exercise.slug < right.exercise.slug) return -1;
  if (left.exercise.slug > right.exercise.slug) return 1;
  return 0;
}

/**
 * Ranks alternatives by movement intent and screens every candidate through the shared
 * eligibility evaluator. `limit` applies independently to the recommended and review lists.
 */
export function findExerciseSubstitutions(
  originalExerciseId: string,
  catalog: readonly TrainingExercise[],
  context: TrainingUserContext,
  options: Readonly<{ limit?: number; excludeExerciseIds?: readonly string[] }> = {},
): ExerciseSubstitutionResult {
  const original = catalog.find(exercise => exercise.slug === originalExerciseId || String(exercise.id) === originalExerciseId);
  if (!original) return { recommended: [], requiresReview: [], excludedIneligibleCount: 0, reasonCodes: ["original_not_found"] };

  const reasonCodes: ExerciseSubstitutionResult["reasonCodes"][number][] = [];
  if (original.primaryMuscle.quality === "unknown" && original.movementPattern.quality === "unknown") {
    reasonCodes.push("insufficient_original_intent_metadata");
  }
  const limit = options.limit === undefined ? 10 : Math.max(0, Math.min(100, Math.floor(options.limit)));
  const excludedRefs = new Set(options.excludeExerciseIds ?? []);
  const candidates = catalog
    .filter(exercise => exercise.slug !== original.slug && !excludedRefs.has(exercise.slug) && !excludedRefs.has(String(exercise.id)))
    .map(exercise => candidateFrom(original, exercise, context))
    .sort(compareCandidates);
  const recommended = candidates.filter(candidate => candidate.eligibility.decision === "eligible").slice(0, limit);
  const requiresReview = candidates.filter(candidate => candidate.eligibility.decision === "needs_review").slice(0, limit);
  const excludedIneligibleCount = candidates.filter(candidate => candidate.eligibility.decision === "ineligible").length;
  if (recommended.length === 0 && requiresReview.length === 0) reasonCodes.push("no_candidate");
  return { recommended, requiresReview, excludedIneligibleCount, reasonCodes };
}
