import type { ExerciseId } from "../../core/contracts";
import type { ProfileField } from "../profile/fields";
import type {
  ProfileConstraint,
  TrainingAvailability,
  TrainingEnvironment,
  TrainingExperience,
} from "../goals-constraints/models";

/** Catalog provenance is separate from a value's presence. `inferred` is never treated as verified. */
export type MetadataQuality = "source" | "curated" | "inferred" | "unknown";

export type ExerciseMetadata<T> =
  | { readonly quality: Exclude<MetadataQuality, "unknown">; readonly value: T }
  | {
      readonly quality: "unknown";
      readonly reason: "not_provided" | "unavailable" | "ambiguous";
    };

export type TrainingProfileField<T> = ProfileField<T>;

export interface TrainingUserContext {
  readonly age: ProfileField<Readonly<{ years: number; asOf: string | null }>>;
  readonly familyRole: ProfileField<"adult" | "senior" | "youth">;
  readonly environment: TrainingProfileField<TrainingEnvironment>;
  readonly experience: TrainingProfileField<TrainingExperience>;
  readonly availability: TrainingProfileField<TrainingAvailability>;
  readonly constraints: TrainingProfileField<ProfileConstraint[]>;
}

export type ExerciseRole = "primary" | "secondary" | "accessory" | "mobility" | "conditioning";
export type RepetitionUnit = "repetitions" | "seconds";

/** Normalized, UI-independent catalog record. `id` and `slug` retain catalog identity. */
export interface TrainingExercise {
  readonly id: ExerciseId | string;
  readonly slug: string;
  readonly name: Readonly<{ en: string; ar?: string }>;
  readonly primaryMuscle: ExerciseMetadata<string>;
  readonly secondaryMuscles: ExerciseMetadata<readonly string[]>;
  readonly movementPattern: ExerciseMetadata<string>;
  readonly category: ExerciseMetadata<string>;
  /** An empty array means missing/ambiguous requirements, never unrestricted access. */
  readonly requiredEquipment: ExerciseMetadata<readonly string[]>;
  /** Screening tags such as `knee_pain`; a known empty list cannot clear a reported constraint. */
  readonly movementRestrictions: ExerciseMetadata<readonly string[]>;
  /** Difficulty is a planning hint, not a safety guarantee or hard prerequisite. */
  readonly experienceLevel: ExerciseMetadata<TrainingExperience>;
  /** Product screening for youth: current catalog policy permits bodyweight technique work only. */
  readonly youthSuitability: ExerciseMetadata<"bodyweight_technique_only" | "requires_calibration" | "not_suitable">;
  readonly role: ExerciseMetadata<ExerciseRole>;
  readonly repetitionUnit: ExerciseMetadata<RepetitionUnit>;
}

export interface EligibilityReason {
  readonly code: EligibilityReasonCode;
  readonly messageKey: string;
  readonly metadataQuality?: MetadataQuality;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export type EligibilityReasonCode =
  | "environment_unknown"
  | "equipment_metadata_unknown"
  | "equipment_metadata_inferred"
  | "equipment_inventory_unknown"
  | "equipment_incompatible"
  | "restriction_report_unknown"
  | "restriction_metadata_unknown"
  | "restriction_metadata_inferred"
  | "restriction_match"
  | "inferred_restriction_match"
  | "unmapped_reported_constraint"
  | "experience_unknown"
  | "advanced_for_reported_experience"
  | "experience_metadata_unknown"
  | "movement_metadata_unknown"
  | "age_unknown"
  | "age_requires_confirmation"
  | "family_role_unknown"
  | "family_role_requires_confirmation"
  | "advanced_for_senior"
  | "youth_suitability_unknown"
  | "youth_requires_calibration"
  | "youth_exercise_unsuitable";

export interface ExerciseEligibility {
  readonly exerciseId: string;
  readonly decision: "eligible" | "ineligible" | "needs_review";
  readonly reasons: readonly EligibilityReason[];
  readonly matchedConstraintCodes: readonly string[];
  readonly missingInformation: readonly string[];
}

export interface PlannedExercise {
  readonly id: string;
  readonly exerciseId: string;
  readonly prescription: Readonly<{
    sets?: number | null;
    repetitions?: Readonly<{ min: number | null; max: number | null; unit: RepetitionUnit }> | null;
    restSeconds?: number | null;
  }>;
}

export interface TrainingSession {
  readonly id: string;
  /** ISO weekday: Monday=1. Null means the caller did not supply a day. */
  readonly weekday: number | null;
  readonly exercises: readonly PlannedExercise[];
  /** Optional estimate from a trusted adapter; the domain does not invent it. */
  readonly estimatedDurationSeconds?: number | null;
}

export interface TrainingPlan {
  readonly id?: string;
  readonly sessions: readonly TrainingSession[];
}

/** Product bounds are explicit and may be replaced by a reviewed product policy. */
export interface PlanValidationPolicy {
  readonly sets: Readonly<{ min: number; max: number }>;
  readonly repetitions: Readonly<{ min: number; max: number }>;
  readonly experience: Readonly<{ beginnerMinRepetitions: number }>;
  readonly restSeconds: Readonly<{ min: number; max: number }>;
  readonly maxExercisesPerSession: number;
  readonly maxSessionsPerWeek: number;
  /** Optional effective generation target when source availability is unknown. */
  readonly expectedSessionsPerWeek: number | null;
  readonly oneSessionPerWeekday: boolean;
  /** Current technique-first product rules, not medical limits. */
  readonly youth: Readonly<{
    maxSessionsPerWeek: number;
    maxSetsPerExercise: number;
    minRepetitions: number;
    maxRepetitions: number;
    minRestSeconds: number;
  }>;
  /** Current product bounds for profiles marked senior or reporting age 65+. */
  readonly senior: Readonly<{ maxSetsPerExercise: number; minRepetitions: number }>;
  /** Reported high blood pressure product guardrails retained from the legacy planner. */
  readonly highBloodPressure: Readonly<{ maxSetsPerExercise: number }>;
}

export const defaultPlanValidationPolicy: PlanValidationPolicy = Object.freeze({
  sets: Object.freeze({ min: 1, max: 8 }),
  repetitions: Object.freeze({ min: 1, max: 50 }),
  experience: Object.freeze({ beginnerMinRepetitions: 6 }),
  restSeconds: Object.freeze({ min: 15, max: 300 }),
  maxExercisesPerSession: 12,
  maxSessionsPerWeek: 7,
  expectedSessionsPerWeek: null,
  oneSessionPerWeekday: false,
  youth: Object.freeze({ maxSessionsPerWeek: 3, maxSetsPerExercise: 3, minRepetitions: 6, maxRepetitions: 15, minRestSeconds: 60 }),
  senior: Object.freeze({ maxSetsPerExercise: 3, minRepetitions: 6 }),
  highBloodPressure: Object.freeze({ maxSetsPerExercise: 3 }),
});

export type PlanIssueCode =
  | "duplicate_session_id"
  | "invalid_session_day"
  | "missing_session_day"
  | "unavailable_training_day"
  | "availability_unknown"
  | "sessions_exceed_weekly_availability"
  | "sessions_do_not_match_weekly_frequency"
  | "too_many_role_sessions"
  | "duplicate_session_day"
  | "session_exceeds_preferred_duration"
  | "too_many_sessions"
  | "too_many_exercises"
  | "duplicate_exercise_in_session"
  | "exercise_not_found"
  | "exercise_ineligible"
  | "exercise_requires_review"
  | "missing_sets"
  | "sets_out_of_bounds"
  | "missing_repetition_range"
  | "invalid_repetition_range"
  | "repetition_unit_mismatch"
  | "repetitions_out_of_bounds"
  | "missing_rest_period"
  | "rest_period_out_of_bounds"
  | "sets_exceed_role_bound"
  | "sets_exceed_health_bound"
  | "repetitions_out_of_role_bounds"
  | "repetitions_below_experience_bound"
  | "rest_below_role_minimum";

export interface PlanValidationIssue {
  readonly code: PlanIssueCode;
  readonly severity: "error" | "review";
  readonly blocking: boolean;
  readonly relatedId?: string;
  readonly messageKey: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export interface PlanValidationResult {
  readonly status: "valid" | "requires_review" | "invalid";
  readonly canSave: boolean;
  readonly issues: readonly PlanValidationIssue[];
}

export interface SubstitutionRankingFactors {
  readonly samePrimaryMuscle: boolean | null;
  readonly sameMovementPattern: boolean | null;
  readonly sameRole: boolean | null;
  readonly sameCategory: boolean | null;
  /** Integer intent points; this is an ordering aid, not a probability or safety score. */
  readonly intentPoints: number;
}

export interface ExerciseSubstitutionCandidate {
  readonly exercise: TrainingExercise;
  readonly eligibility: ExerciseEligibility;
  readonly factors: SubstitutionRankingFactors;
  readonly reasons: readonly string[];
  readonly differences: readonly string[];
}

export interface ExerciseSubstitutionResult {
  readonly recommended: readonly ExerciseSubstitutionCandidate[];
  readonly requiresReview: readonly ExerciseSubstitutionCandidate[];
  readonly excludedIneligibleCount: number;
  readonly reasonCodes: readonly ("original_not_found" | "insufficient_original_intent_metadata" | "no_candidate")[];
}
