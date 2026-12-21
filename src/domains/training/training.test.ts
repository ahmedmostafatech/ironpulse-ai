import assert from "node:assert/strict";
import { test } from "node:test";
import {
  defaultPlanValidationPolicy,
  evaluateExerciseEligibility,
  findExerciseSubstitutions,
  validateTrainingPlan,
  type ExerciseMetadata,
  type PlannedExercise,
  type TrainingExercise,
  type TrainingSession,
  type TrainingUserContext,
} from "./index";

const known = <T>(value: T, source: "user_reported" | "legacy_import" = "user_reported"): any => ({
  status: "known" as const,
  value,
  provenance: { source, recordedOn: source === "user_reported" ? "2026-12-20" : null },
});
const metadata = <T>(value: T, quality: "source" | "curated" | "inferred" = "curated"): ExerciseMetadata<T> => ({ quality, value });
const unknownMetadata = <T>(reason: "not_provided" | "unavailable" | "ambiguous" = "not_provided"): ExerciseMetadata<T> => ({ quality: "unknown", reason });

function context(overrides: Partial<TrainingUserContext> = {}): TrainingUserContext {
  return {
    age: known({ years: 32, asOf: "2026-12-20" }),
    familyRole: known("adult"),
    environment: known({ kind: "full_gym", equipment: ["barbell", "bench", "dumbbell"] }),
    experience: known("intermediate"),
    availability: known({ daysPerWeek: 1, weekdays: [1], preferredSessionDuration: { value: 3_600, unit: "s" }, schedulingPreference: "fixed_days" }),
    constraints: known([]),
    ...overrides,
  };
}

function exercise(overrides: Partial<TrainingExercise> = {}): TrainingExercise {
  return {
    id: "10000000-0000-4000-8000-000000000001",
    slug: "barbell-bench-press",
    name: { en: "Barbell Bench Press" },
    primaryMuscle: metadata("chest"),
    secondaryMuscles: metadata(["triceps"]),
    movementPattern: metadata("horizontal_push"),
    category: metadata("strength"),
    requiredEquipment: metadata(["barbell", "bench"]),
    movementRestrictions: metadata([]),
    experienceLevel: metadata("intermediate"),
    youthSuitability: metadata("not_suitable"),
    role: metadata("primary"),
    repetitionUnit: metadata("repetitions"),
    ...overrides,
  };
}

function planned(exerciseId: string, id = "set-1"): PlannedExercise {
  return { id, exerciseId, prescription: { sets: 3, repetitions: { min: 8, max: 12, unit: "repetitions" as const }, restSeconds: 120 } };
}

function session(exercises: PlannedExercise[], weekday: number | null = 1, id = "session-1"): TrainingSession {
  return { id, weekday, exercises };
}

test("eligibility respects explicit bodyweight and inventory semantics", () => {
  const bodyweight = exercise({ slug: "push-up", requiredEquipment: metadata([]) });
  const bodyweightContext = context({ environment: known({ kind: "bodyweight_only" }) });
  assert.equal(evaluateExerciseEligibility(bodyweight, bodyweightContext).decision, "eligible");
  assert.equal(evaluateExerciseEligibility(exercise(), bodyweightContext).decision, "ineligible");

  const unknownInventory = context({ environment: known({ kind: "full_gym", equipment: null }) });
  const result = evaluateExerciseEligibility(exercise(), unknownInventory);
  assert.equal(result.decision, "needs_review");
  assert.ok(result.reasons.some(reason => reason.code === "equipment_inventory_unknown"));

  const inferredEquipment = evaluateExerciseEligibility(exercise({ requiredEquipment: metadata(["barbell"], "inferred") }), context({ environment: known({ kind: "home_gym", equipment: [] }) }));
  assert.equal(inferredEquipment.decision, "needs_review");
  assert.ok(inferredEquipment.reasons.some(reason => reason.code === "equipment_metadata_inferred"));
});

test("unknown profile context and legacy values stay reviewable", () => {
  const result = evaluateExerciseEligibility(exercise(), context({
    age: { status: "unknown", reason: "not_provided" },
    familyRole: { status: "unknown", reason: "not_provided" },
    experience: { status: "unknown", reason: "not_provided" },
    environment: { status: "unknown", reason: "not_provided" },
    constraints: { status: "unknown", reason: "not_provided" },
  }));
  assert.equal(result.decision, "needs_review");
  assert.deepEqual(result.missingInformation, ["personal.age", "personal.familyRole", "training.constraints", "training.environment", "training.experience"]);
  assert.ok(result.reasons.some(reason => reason.code === "restriction_report_unknown"));

  const legacy = evaluateExerciseEligibility(exercise(), context({ environment: known({ kind: "full_gym", equipment: ["barbell", "bench"] }, "legacy_import") }));
  assert.equal(legacy.decision, "needs_review");
});

test("constraint screening distinguishes trusted matches, inferred matches and unknown metadata", () => {
  const constraint = { kind: "injury" as const, description: "Knee pain", code: "knee_pain", affectedArea: "knee", status: "active" as const, evidence: { kind: "user_reported" as const } };
  const kneeContext = context({ constraints: known([constraint]) });
  const sourceMatch = evaluateExerciseEligibility(exercise({ movementRestrictions: metadata(["knee_pain"], "source") }), kneeContext);
  assert.equal(sourceMatch.decision, "ineligible");
  assert.deepEqual(sourceMatch.matchedConstraintCodes, ["knee_pain"]);

  const inferredMatch = evaluateExerciseEligibility(exercise({ movementRestrictions: metadata(["knee_pain"], "inferred") }), kneeContext);
  assert.equal(inferredMatch.decision, "needs_review");
  assert.ok(inferredMatch.reasons.some(reason => reason.code === "inferred_restriction_match"));
  const incompleteInferredList = evaluateExerciseEligibility(exercise({ movementRestrictions: metadata(["wrist_pain"], "inferred") }), kneeContext);
  assert.equal(incompleteInferredList.decision, "needs_review");
  assert.ok(incompleteInferredList.reasons.some(reason => reason.code === "restriction_metadata_inferred"));

  const missing = evaluateExerciseEligibility(exercise({ movementRestrictions: unknownMetadata("unavailable") }), kneeContext);
  assert.equal(missing.decision, "needs_review");
  assert.ok(missing.reasons.some(reason => reason.code === "restriction_metadata_unknown"));
  const empty = evaluateExerciseEligibility(exercise({ movementRestrictions: metadata([]) }), kneeContext);
  assert.equal(empty.decision, "needs_review");
  assert.ok(empty.reasons.some(reason => reason.details?.reason === "empty_not_proof"));

  const equipmentLimit = { kind: "equipment_limitation" as const, description: "No barbell", code: null, affectedArea: null, status: "active" as const, evidence: { kind: "user_reported" as const }, excludedEquipment: ["barbell"] };
  assert.equal(evaluateExerciseEligibility(exercise(), context({ constraints: known([equipmentLimit]) })).decision, "ineligible");
});

test("age and family-role policies screen senior advanced and youth suitability", () => {
  const senior = context({ age: known({ years: 65, asOf: "2026-12-20" }) });
  const advanced = exercise({ experienceLevel: metadata("advanced", "source") });
  assert.equal(evaluateExerciseEligibility(advanced, senior).decision, "ineligible");

  const youth = context({ age: known({ years: 16, asOf: "2026-12-20" }), familyRole: known("youth") });
  const bodyweightExercise = exercise({ slug: "bodyweight-squat", requiredEquipment: metadata([]), youthSuitability: metadata("bodyweight_technique_only") });
  assert.equal(evaluateExerciseEligibility(bodyweightExercise, youth).decision, "eligible");
  const calibrationRequired = exercise({ youthSuitability: metadata("requires_calibration") });
  assert.equal(evaluateExerciseEligibility(calibrationRequired, youth).decision, "ineligible");
  const inferredSuitability = exercise({ youthSuitability: metadata("bodyweight_technique_only", "inferred") });
  assert.equal(evaluateExerciseEligibility(inferredSuitability, youth).decision, "needs_review");
});

test("plan validation accepts UUID or slug references and requires the known weekly frequency", () => {
  const item = exercise();
  const plan = { sessions: [session([planned(String(item.id))])] };
  const before = structuredClone(plan);
  assert.deepEqual(validateTrainingPlan(plan, [item], context()), { status: "valid", canSave: true, issues: [] });
  assert.deepEqual(plan, before);

  const fewerSessions = { sessions: [session([planned(item.slug)])] };
  const availability = known({ daysPerWeek: 2, weekdays: [1, 4], preferredSessionDuration: null, schedulingPreference: "flexible" });
  const invalid = validateTrainingPlan(fewerSessions, [item], context({ availability }));
  assert.equal(invalid.status, "invalid");
  assert.ok(invalid.issues.some(issue => issue.code === "sessions_do_not_match_weekly_frequency" && issue.blocking));
});

test("plan validation reports prescription bounds and shared eligibility decisions", () => {
  const item = exercise();
  const invalidPlan = {
    sessions: [session([{ id: "set-1", exerciseId: item.slug, prescription: { sets: 9, repetitions: { min: 0, max: 51, unit: "seconds" as const }, restSeconds: 301 } }])],
  };
  const result = validateTrainingPlan(invalidPlan, [item], context());
  assert.equal(result.status, "invalid");
  assert.ok(result.issues.some(issue => issue.code === "sets_out_of_bounds"));
  assert.ok(result.issues.some(issue => issue.code === "repetitions_out_of_bounds"));
  assert.ok(result.issues.some(issue => issue.code === "repetition_unit_mismatch"));
  assert.ok(result.issues.some(issue => issue.code === "rest_period_out_of_bounds"));

  const knee = { kind: "injury" as const, description: "Knee pain", code: "knee_pain", affectedArea: "knee", status: "active" as const, evidence: { kind: "user_reported" as const } };
  const ineligible = validateTrainingPlan({ sessions: [session([planned(item.slug)])] }, [exercise({ movementRestrictions: metadata(["knee_pain"]) })], context({ constraints: known([knee]) }));
  assert.equal(ineligible.issues.find(issue => issue.code === "exercise_ineligible")?.blocking, true);
});

test("role bounds are configurable product policy and apply to sessions, sets, repetitions and rest", () => {
  const youthContext = context({
    age: known({ years: 16, asOf: "2026-12-20" }),
    familyRole: known("youth"),
    availability: known({ daysPerWeek: 4, weekdays: [1, 2, 4, 6], preferredSessionDuration: null, schedulingPreference: "fixed_days" }),
  });
  const youthExercise = exercise({ slug: "bodyweight-squat", requiredEquipment: metadata([]), youthSuitability: metadata("bodyweight_technique_only") });
  const youthSessions = [1, 2, 4, 6].map((day, i) => session([{
    id: `set-${i}`,
    exerciseId: youthExercise.slug,
    prescription: { sets: 4, repetitions: { min: 5, max: 16, unit: "repetitions" as const }, restSeconds: 30 },
  }], day, `session-${i}`));
  const youthResult = validateTrainingPlan({ sessions: youthSessions }, [youthExercise], youthContext);
  assert.ok(youthResult.issues.some(issue => issue.code === "too_many_role_sessions"));
  assert.ok(youthResult.issues.some(issue => issue.code === "sets_exceed_role_bound"));
  assert.ok(youthResult.issues.some(issue => issue.code === "repetitions_out_of_role_bounds"));
  assert.ok(youthResult.issues.some(issue => issue.code === "rest_below_role_minimum"));

  const custom = { ...defaultPlanValidationPolicy, youth: { ...defaultPlanValidationPolicy.youth, maxSessionsPerWeek: 5, maxSetsPerExercise: 5, minRepetitions: 1, maxRepetitions: 50, minRestSeconds: 15 } };
  const relaxed = validateTrainingPlan({ sessions: youthSessions }, [youthExercise], youthContext, custom);
  assert.ok(!relaxed.issues.some(issue => issue.code === "too_many_role_sessions" || issue.code === "sets_exceed_role_bound" || issue.code === "repetitions_out_of_role_bounds" || issue.code === "rest_below_role_minimum"));
});

test("reported high blood pressure blocks static holds and excessive sets deterministically", () => {
  const highBloodPressure = {
    kind: "health_restriction" as const,
    description: "High blood pressure",
    code: "high_blood_pressure",
    affectedArea: null,
    status: "active" as const,
    evidence: { kind: "user_reported" as const },
  };
  const constrained = context({ constraints: known([highBloodPressure]) });
  const hold = exercise({ slug: "plank", movementPattern: metadata("anti_extension"), repetitionUnit: metadata("seconds") });
  assert.equal(evaluateExerciseEligibility(hold, constrained).decision, "ineligible");

  const excessiveSets = { sessions: [session([{
    ...planned(hold.slug),
    prescription: { sets: 4, repetitions: { min: 8, max: 12, unit: "repetitions" as const }, restSeconds: 90 },
  }])] };
  const result = validateTrainingPlan(excessiveSets, [hold], constrained);
  assert.equal(result.canSave, false);
  assert.ok(result.issues.some(issue => issue.code === "sets_exceed_health_bound"));
});

test("generation enforces its effective frequency even when profile availability is unknown", () => {
  const item = exercise();
  const plan = { sessions: [session([planned(item.slug)])] };
  const result = validateTrainingPlan(plan, [item], context({
    availability: { status: "unknown", reason: "not_provided" },
  }), { ...defaultPlanValidationPolicy, expectedSessionsPerWeek: 3 });
  assert.equal(result.canSave, false);
  assert.ok(result.issues.some(issue => issue.code === "sessions_do_not_match_weekly_frequency"));
});

test("substitutions use shared eligibility and return sorted eligible and review buckets", () => {
  const original = exercise({ slug: "original-press" });
  const exact = exercise({ id: "exact", slug: "a-exact-match", requiredEquipment: metadata([]) });
  const tied = exercise({ id: "tied", slug: "b-exact-match", requiredEquipment: metadata([]) });
  const review = exercise({ id: "review", slug: "review-metadata", requiredEquipment: unknownMetadata("ambiguous") });
  const excluded = exercise({ id: "excluded", slug: "z-needs-barbell", requiredEquipment: metadata(["barbell"]) });
  const restrictedContext = context({ environment: known({ kind: "home_gym", equipment: ["dumbbell", "bench"] }) });
  const result = findExerciseSubstitutions(original.slug, [original, tied, review, excluded, exact], restrictedContext);
  assert.deepEqual(result.recommended.map(candidate => candidate.exercise.slug), ["a-exact-match", "b-exact-match"]);
  assert.deepEqual(result.requiresReview.map(candidate => candidate.exercise.slug), ["review-metadata"]);
  assert.equal(result.excludedIneligibleCount, 1);
  assert.equal(result.recommended[0].factors.intentPoints, 30);
  assert.ok(result.requiresReview[0].eligibility.reasons.some(reason => reason.code === "equipment_metadata_unknown"));

  const withoutExisting = findExerciseSubstitutions(original.slug, [original, tied, review, excluded, exact], restrictedContext, {
    excludeExerciseIds: [exact.slug, String(tied.id), excluded.slug],
  });
  assert.deepEqual(withoutExisting.recommended, []);
  assert.deepEqual(withoutExisting.requiresReview.map(candidate => candidate.exercise.slug), ["review-metadata"]);
  assert.equal(withoutExisting.excludedIneligibleCount, 0);
});

test("substitutions report missing originals and stable metadata reasons", () => {
  assert.deepEqual(findExerciseSubstitutions("missing", [], context()), { recommended: [], requiresReview: [], excludedIneligibleCount: 0, reasonCodes: ["original_not_found"] });
  const sparseOriginal = exercise({ slug: "sparse", primaryMuscle: unknownMetadata(), movementPattern: unknownMetadata() });
  const candidate = exercise({ slug: "candidate" });
  const result = findExerciseSubstitutions(sparseOriginal.slug, [candidate, sparseOriginal], context());
  assert.ok(result.reasonCodes.includes("insufficient_original_intent_metadata"));
  assert.deepEqual(result.recommended[0].differences, ["unknown_primary_muscle", "unknown_movement_pattern"]);
});
