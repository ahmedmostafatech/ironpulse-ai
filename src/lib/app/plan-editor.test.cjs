const assert = require("node:assert/strict");
const test = require("node:test");
require("tsx/cjs");
const { defaultProfile } = require("./types.ts");
const { trainingContextFromLegacyAppProfile, trainingContextFromPlanInput } = require("../../application/training/adapters.ts");
const { catalog, startingLoad } = require("./plan-generation.ts");
const {
  alternatives, draftResponse, editablePlan, editorLimits, planPreferences, swapExercise,
} = require("./plan-editor.ts");

const rawPreferences = planPreferences(defaultProfile);
const equipment = [...new Set(catalog.flatMap((item) => item.equipment).filter((item) => item.toLowerCase() !== "unspecified"))];
const preferences = {
  ...rawPreferences,
  metrics: { ...rawPreferences.metrics, experience: "beginner" },
  equipment,
};
const context = (input = preferences) => trainingContextFromPlanInput(input);
const exercise = {
  exercise_id: "33333333-3333-4333-8333-333333333333",
  exercise_slug: "neutral-grip-dumbbell-press", name_en: "Neutral-Grip Dumbbell Bench Press",
  sets: 3, reps_min: 8, reps_max: 12, rest_seconds: 90, starting_weight_kg: 3, notes: "Keep grip neutral.",
};
const plan = {
  days: [{ day: 1, name: "Day 1", exercises: [exercise] }],
  citations: [{ title: "Source" }], profile: { age: 28 }, nutrition: { calories: 2100, protein_g: 110, note: "Estimates" },
};

test("the editor accepts unsaved drafts and preserves existing plan metadata", () => {
  const record = { plan, id: crypto.randomUUID(), title: "My week", status: "draft", goal: "strength", created_at: new Date().toISOString() };
  assert.deepEqual(draftResponse.parse(record), record);
  assert.equal(draftResponse.safeParse({ ...record, status: "active" }).success, false);
  for (const patch of [{ reps_min: 13 }, { sets: 0 }, { sets: 1.5 }, { starting_weight_kg: -1 }, { starting_weight_kg: 501 }]) {
    const invalid = { days: [{ day: 1, name: "Day 1", exercises: [{ ...exercise, ...patch }] }] };
    assert.equal(editablePlan.safeParse(invalid).success, false);
  }
});

test("swaps use shared eligibility, exclude other exercises that day, and separate review candidates", () => {
  const day = [exercise, { ...exercise, exercise_slug: "machine-chest-press" }];
  const healthy = alternatives(context(), day, exercise);
  assert.ok(healthy.recommended.some((item) => item.factors.samePrimaryMuscle === true));
  assert.ok(healthy.recommended.every((item) => day.every((entry) => entry.exercise_slug !== item.exercise.slug)));
  assert.ok(healthy.recommended.every((item) => item.eligibility.decision === "eligible"));
  assert.ok(healthy.requiresReview.every((item) => item.eligibility.decision === "needs_review"));

  const restricted = alternatives(context({ ...preferences, injuries: ["wrist_pain"] }), day, exercise);
  assert.ok(restricted.requiresReview.length > 0);
  assert.ok([...restricted.recommended, ...restricted.requiresReview].every((item) =>
    day.every((entry) => entry.exercise_slug !== item.exercise.slug)));
});

test("substitution replaces stale instructions and calculates a new starting load", () => {
  const options = alternatives(context(), [exercise], exercise);
  const replacement = swapExercise(preferences, context(), exercise, catalog.find((item) => item.slug === "push-up"));
  assert.equal(replacement.exercise_slug, "push-up");
  assert.equal(replacement.starting_weight_kg, 0);
  assert.equal(replacement.load_status, "bodyweight_only");
  assert.equal(replacement.sets, exercise.sets);
  assert.equal(replacement.notes, "");
});

test("replacement loads follow the same stored context used for validation", () => {
  const seniorInput = {
    ...preferences,
    metrics: { ...preferences.metrics, age: 65 },
    family_role: "senior",
  };
  const seniorContext = context(seniorInput);
  const replacementExercise = catalog.find((item) => item.slug === "barbell-bench-press");
  const replacement = swapExercise(preferences, seniorContext, exercise, replacementExercise);
  const expected = startingLoad(seniorInput, replacementExercise);
  const currentProfileLoad = startingLoad(preferences, replacementExercise);
  assert.equal(replacement.starting_weight_kg, expected.starting_weight_kg);
  assert.equal(replacement.load_status, expected.load_status);
  assert.notEqual(replacement.starting_weight_kg, currentProfileLoad.starting_weight_kg);

  const unconfirmedContext = trainingContextFromLegacyAppProfile({ ...defaultProfile, age: 65, family_role: "senior" });
  const unconfirmedSwap = swapExercise(preferences, unconfirmedContext, exercise, replacementExercise);
  assert.equal(unconfirmedSwap.starting_weight_kg, 0);
  assert.equal(unconfirmedSwap.load_status, "requires_calibration");

  const unknownContext = trainingContextFromPlanInput(preferences, {
    experience: false, injuries: false, medicalNotes: false,
  });
  const unknownLoad = startingLoad(preferences, replacementExercise, unknownContext);
  assert.equal(unknownLoad.starting_weight_kg, 0);
  assert.equal(unknownLoad.load_status, "requires_calibration");
});

test("youth, senior and high blood pressure limits apply during editing", () => {
  const youth = context({ ...preferences, metrics: { ...preferences.metrics, age: 14 }, family_role: "youth" });
  assert.deepEqual(editorLimits(youth), { youth: true, minReps: 6, maxWeight: 0, maxReps: 15, maxSets: 3 });
  assert.equal(editorLimits(context({ ...preferences, metrics: { ...preferences.metrics, age: 65 } })).maxSets, 3);
  assert.equal(editorLimits(context({ ...preferences, injuries: ["high_blood_pressure"] })).maxSets, 3);
});
