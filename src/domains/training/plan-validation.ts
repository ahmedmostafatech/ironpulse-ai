import {
  defaultPlanValidationPolicy,
  type PlanValidationIssue,
  type PlanValidationPolicy,
  type PlanValidationResult,
  type TrainingExercise,
  type TrainingPlan,
  type TrainingSession,
  type TrainingUserContext,
} from "./contracts";
import { evaluateExerciseEligibility } from "./eligibility";

function validBoundedInteger(value: unknown, bounds: Readonly<{ min: number; max: number }>): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= bounds.min && value <= bounds.max;
}

function appendIssue(issues: PlanValidationIssue[], issue: PlanValidationIssue): void {
  issues.push(issue);
}

function exerciseMap(catalog: readonly TrainingExercise[]): Map<string, TrainingExercise> {
  const byReference = new Map<string, TrainingExercise>();
  for (const exercise of catalog) {
    // A slug is the stable domain identity; UUIDs remain accepted at storage boundaries.
    byReference.set(exercise.slug, exercise);
    byReference.set(String(exercise.id), exercise);
  }
  return byReference;
}

function validateExercisePrescription(
  exerciseId: string,
  prescription: TrainingSession["exercises"][number]["prescription"],
  unit: TrainingExercise["repetitionUnit"],
  policy: PlanValidationPolicy,
  familyPolicy: "youth" | "senior" | null,
  isBeginner: boolean,
  hasHighBloodPressure: boolean,
  issues: PlanValidationIssue[],
): void {
  if (prescription.sets == null) {
    appendIssue(issues, { code: "missing_sets", severity: "error", blocking: true, relatedId: exerciseId, messageKey: "training.plan.missing_sets" });
  } else if (!validBoundedInteger(prescription.sets, policy.sets)) {
    appendIssue(issues, { code: "sets_out_of_bounds", severity: "error", blocking: true, relatedId: exerciseId, messageKey: "training.plan.sets_out_of_bounds", details: { min: policy.sets.min, max: policy.sets.max } });
  }
  if (typeof prescription.sets === "number" && Number.isInteger(prescription.sets)) {
    const maxSets = familyPolicy === "youth" ? policy.youth.maxSetsPerExercise
      : familyPolicy === "senior" ? policy.senior.maxSetsPerExercise : null;
    if (maxSets !== null && prescription.sets > maxSets) {
      appendIssue(issues, { code: "sets_exceed_role_bound", severity: "error", blocking: true, relatedId: exerciseId, messageKey: "training.plan.sets_exceed_role_bound", details: { familyPolicy, max: maxSets, actual: prescription.sets } });
    }
    if (hasHighBloodPressure && prescription.sets > policy.highBloodPressure.maxSetsPerExercise) {
      appendIssue(issues, { code: "sets_exceed_health_bound", severity: "error", blocking: true, relatedId: exerciseId, messageKey: "training.plan.sets_exceed_health_bound", details: { max: policy.highBloodPressure.maxSetsPerExercise, actual: prescription.sets } });
    }
  }

  const range = prescription.repetitions;
  if (range == null) {
    appendIssue(issues, { code: "missing_repetition_range", severity: "error", blocking: true, relatedId: exerciseId, messageKey: "training.plan.missing_repetition_range" });
  } else if (range.min == null || range.max == null) {
    appendIssue(issues, { code: "missing_repetition_range", severity: "error", blocking: true, relatedId: exerciseId, messageKey: "training.plan.missing_repetition_range" });
  } else if (!Number.isInteger(range.min) || !Number.isInteger(range.max) || range.min > range.max) {
    appendIssue(issues, { code: "invalid_repetition_range", severity: "error", blocking: true, relatedId: exerciseId, messageKey: "training.plan.invalid_repetition_range" });
  } else if (range.unit !== "repetitions" && range.unit !== "seconds") {
    appendIssue(issues, { code: "invalid_repetition_range", severity: "error", blocking: true, relatedId: exerciseId, messageKey: "training.plan.invalid_repetition_unit" });
  } else {
    if (!validBoundedInteger(range.min, policy.repetitions) || !validBoundedInteger(range.max, policy.repetitions)) {
      appendIssue(issues, { code: "repetitions_out_of_bounds", severity: "error", blocking: true, relatedId: exerciseId, messageKey: "training.plan.repetitions_out_of_bounds", details: { min: policy.repetitions.min, max: policy.repetitions.max } });
    }
    if (unit.quality !== "unknown" && unit.value !== range.unit) {
      appendIssue(issues, { code: "repetition_unit_mismatch", severity: "error", blocking: true, relatedId: exerciseId, messageKey: "training.plan.repetition_unit_mismatch", details: { expected: unit.value, supplied: range.unit } });
    }
    if (range.unit === "repetitions" && familyPolicy !== null) {
      const min = familyPolicy === "youth" ? policy.youth.minRepetitions : policy.senior.minRepetitions;
      const max = familyPolicy === "youth" ? policy.youth.maxRepetitions : null;
      if (range.min < min || range.max < min || (max !== null && (range.min > max || range.max > max))) {
        appendIssue(issues, { code: "repetitions_out_of_role_bounds", severity: "error", blocking: true, relatedId: exerciseId, messageKey: "training.plan.repetitions_out_of_role_bounds", details: { familyPolicy, min, max, actualMin: range.min, actualMax: range.max } });
      }
    }
    if (range.unit === "repetitions" && isBeginner && range.min < policy.experience.beginnerMinRepetitions) {
      appendIssue(issues, { code: "repetitions_below_experience_bound", severity: "error", blocking: true, relatedId: exerciseId, messageKey: "training.plan.repetitions_below_experience_bound", details: { min: policy.experience.beginnerMinRepetitions, actual: range.min } });
    }
  }

  if (prescription.restSeconds == null) {
    appendIssue(issues, { code: "missing_rest_period", severity: "error", blocking: true, relatedId: exerciseId, messageKey: "training.plan.missing_rest_period" });
  } else if (!validBoundedInteger(prescription.restSeconds, policy.restSeconds)) {
    appendIssue(issues, { code: "rest_period_out_of_bounds", severity: "error", blocking: true, relatedId: exerciseId, messageKey: "training.plan.rest_period_out_of_bounds", details: { min: policy.restSeconds.min, max: policy.restSeconds.max } });
  }
  if (familyPolicy === "youth" && typeof prescription.restSeconds === "number" && Number.isInteger(prescription.restSeconds) && prescription.restSeconds < policy.youth.minRestSeconds) {
    appendIssue(issues, { code: "rest_below_role_minimum", severity: "error", blocking: true, relatedId: exerciseId, messageKey: "training.plan.rest_below_role_minimum", details: { familyPolicy, min: policy.youth.minRestSeconds, actual: prescription.restSeconds } });
  }
}

/** Validates plan structure, prescriptions and the same exercise eligibility used by substitutions. */
export function validateTrainingPlan(
  plan: TrainingPlan,
  catalog: readonly TrainingExercise[],
  context: TrainingUserContext,
  policy: PlanValidationPolicy = defaultPlanValidationPolicy,
): PlanValidationResult {
  const issues: PlanValidationIssue[] = [];
  const byReference = exerciseMap(catalog);
  const sessionIds = new Set<string>();
  const weekdays = new Set<number>();
  const reportedAge = context.age.status === "known" ? context.age.value.years : null;
  const reportedRole = context.familyRole.status === "known" ? context.familyRole.value : null;
  const familyPolicy: "youth" | "senior" | null = reportedRole === "youth" || (reportedAge !== null && reportedAge < 18)
    ? "youth"
    : reportedRole === "senior" || (reportedAge !== null && reportedAge >= 65) ? "senior" : null;
  const isBeginner = context.experience.status === "known" && context.experience.value === "beginner";
  const hasHighBloodPressure = context.constraints.status === "known"
    && context.constraints.value.some(constraint => constraint.status !== "resolved"
      && constraint.kind === "health_restriction"
      && constraint.code?.trim().toLowerCase().replace(/[\s-]+/g, "_") === "high_blood_pressure");

  if (plan.sessions.length > policy.maxSessionsPerWeek) {
    appendIssue(issues, { code: "too_many_sessions", severity: "error", blocking: true, messageKey: "training.plan.too_many_sessions", details: { max: policy.maxSessionsPerWeek } });
  }
  if (familyPolicy === "youth" && plan.sessions.length > policy.youth.maxSessionsPerWeek) {
    appendIssue(issues, { code: "too_many_role_sessions", severity: "error", blocking: true, messageKey: "training.plan.too_many_role_sessions", details: { familyPolicy, max: policy.youth.maxSessionsPerWeek, actual: plan.sessions.length } });
  }

  const availability = context.availability;
  if (plan.sessions.length > 0 && availability.status === "unknown") {
    appendIssue(issues, { code: "availability_unknown", severity: "review", blocking: false, messageKey: "training.plan.availability_unknown" });
  } else if (plan.sessions.length > 0 && availability.status === "known" && availability.provenance.source !== "user_reported") {
    appendIssue(issues, { code: "availability_unknown", severity: "review", blocking: false, messageKey: "training.plan.availability_requires_confirmation" });
  }
  if (availability.status === "known") {
    const { daysPerWeek, weekdays: availableWeekdays } = availability.value;
    if (daysPerWeek !== null && plan.sessions.length !== daysPerWeek) {
      appendIssue(issues, { code: "sessions_do_not_match_weekly_frequency", severity: "error", blocking: true, messageKey: "training.plan.sessions_do_not_match_weekly_frequency", details: { expected: daysPerWeek, actual: plan.sessions.length } });
    } else if (daysPerWeek === null && availableWeekdays !== null && plan.sessions.length > availableWeekdays.length) {
      appendIssue(issues, { code: "sessions_exceed_weekly_availability", severity: "error", blocking: true, messageKey: "training.plan.sessions_exceed_weekly_availability", details: { max: availableWeekdays.length, actual: plan.sessions.length } });
    }
  } else if (policy.expectedSessionsPerWeek !== null && plan.sessions.length !== policy.expectedSessionsPerWeek) {
    appendIssue(issues, { code: "sessions_do_not_match_weekly_frequency", severity: "error", blocking: true, messageKey: "training.plan.sessions_do_not_match_weekly_frequency", details: { expected: policy.expectedSessionsPerWeek, actual: plan.sessions.length } });
  }

  for (const session of plan.sessions) {
    if (sessionIds.has(session.id)) {
      appendIssue(issues, { code: "duplicate_session_id", severity: "error", blocking: true, relatedId: session.id, messageKey: "training.plan.duplicate_session_id" });
    }
    sessionIds.add(session.id);

    if (session.weekday === null) {
      appendIssue(issues, { code: "missing_session_day", severity: "review", blocking: false, relatedId: session.id, messageKey: "training.plan.missing_session_day" });
    } else if (!Number.isInteger(session.weekday) || session.weekday < 1 || session.weekday > 7) {
      appendIssue(issues, { code: "invalid_session_day", severity: "error", blocking: true, relatedId: session.id, messageKey: "training.plan.invalid_session_day" });
    } else {
      if (availability.status === "known" && availability.value.weekdays !== null && !availability.value.weekdays.includes(session.weekday)) {
        appendIssue(issues, { code: "unavailable_training_day", severity: "error", blocking: true, relatedId: session.id, messageKey: "training.plan.unavailable_training_day", details: { weekday: session.weekday } });
      }
      if (policy.oneSessionPerWeekday && weekdays.has(session.weekday)) {
        appendIssue(issues, { code: "duplicate_session_day", severity: "error", blocking: true, relatedId: session.id, messageKey: "training.plan.duplicate_session_day", details: { weekday: session.weekday } });
      }
      weekdays.add(session.weekday);
    }

    if (session.exercises.length > policy.maxExercisesPerSession) {
      appendIssue(issues, { code: "too_many_exercises", severity: "error", blocking: true, relatedId: session.id, messageKey: "training.plan.too_many_exercises", details: { max: policy.maxExercisesPerSession, actual: session.exercises.length } });
    }
    if (session.estimatedDurationSeconds != null && availability.status === "known" && availability.value.preferredSessionDuration !== null && session.estimatedDurationSeconds > availability.value.preferredSessionDuration.value) {
      appendIssue(issues, { code: "session_exceeds_preferred_duration", severity: "review", blocking: false, relatedId: session.id, messageKey: "training.plan.session_exceeds_preferred_duration", details: { preferredSeconds: availability.value.preferredSessionDuration.value, estimatedSeconds: session.estimatedDurationSeconds } });
    }

    const exerciseIds = new Set<string>();
    for (const planned of session.exercises) {
      const exercise = byReference.get(planned.exerciseId);
      const canonical = exercise?.slug ?? planned.exerciseId;
      if (exerciseIds.has(canonical)) {
        appendIssue(issues, { code: "duplicate_exercise_in_session", severity: "error", blocking: true, relatedId: planned.id, messageKey: "training.plan.duplicate_exercise_in_session", details: { exerciseId: canonical } });
      }
      exerciseIds.add(canonical);
      if (!exercise) {
        appendIssue(issues, { code: "exercise_not_found", severity: "error", blocking: true, relatedId: planned.id, messageKey: "training.plan.exercise_not_found", details: { exerciseId: planned.exerciseId } });
        continue;
      }

      const eligibility = evaluateExerciseEligibility(exercise, context);
      if (eligibility.decision === "ineligible") {
        appendIssue(issues, { code: "exercise_ineligible", severity: "error", blocking: true, relatedId: planned.id, messageKey: "training.plan.exercise_ineligible", details: { exerciseId: exercise.slug, reasons: eligibility.reasons.map(reason => reason.code).join(",") } });
      } else if (eligibility.decision === "needs_review") {
        appendIssue(issues, { code: "exercise_requires_review", severity: "review", blocking: false, relatedId: planned.id, messageKey: "training.plan.exercise_requires_review", details: { exerciseId: exercise.slug, reasons: eligibility.reasons.map(reason => reason.code).join(",") } });
      }
      validateExercisePrescription(planned.id, planned.prescription, exercise.repetitionUnit, policy, familyPolicy, isBeginner, hasHighBloodPressure, issues);
    }
  }

  const status = issues.some(issue => issue.blocking)
    ? "invalid"
    : issues.some(issue => issue.severity === "review") ? "requires_review" : "valid";
  return { status, canSave: !issues.some(issue => issue.blocking), issues };
}
