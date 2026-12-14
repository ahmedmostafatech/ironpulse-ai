const assert = require("node:assert/strict");
const test = require("node:test");
require("tsx/cjs");
const { defaultProfile } = require("./types.ts");
const {
  alternatives, draftResponse, editablePlan, editorLimits, eligibleCatalog, planPreferences, swapExercise,
} = require("./plan-editor.ts");

const preferences = planPreferences(defaultProfile);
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

test("swaps use the same primary muscle, exclude other exercises that day, and respect injuries", () => {
  const day = [exercise, { ...exercise, exercise_slug: "machine-chest-press" }];
  const healthy = alternatives(eligibleCatalog(preferences), day, exercise);
  assert.ok(healthy.some((item) => item.slug === "push-up"));
  const restricted = alternatives(eligibleCatalog({ ...preferences, injuries: ["wrist_pain"] }), day, exercise);
  assert.ok(restricted.length > 0 && restricted.length < healthy.length);
  assert.ok(restricted.every((item) => item.primary_muscle === "Chest" && !item.contraindications.includes("wrist_pain")));
  assert.ok(restricted.every((item) => day.every((entry) => entry.exercise_slug !== item.slug)));
});

test("substitution replaces stale instructions and calculates a new starting load", () => {
  const options = alternatives(eligibleCatalog(preferences), [exercise], exercise);
  const replacement = swapExercise(preferences, exercise, options.find((item) => item.slug === "push-up"));
  assert.equal(replacement.exercise_slug, "push-up");
  assert.equal(replacement.starting_weight_kg, 0);
  assert.equal(replacement.load_status, "bodyweight_only");
  assert.equal(replacement.sets, exercise.sets);
  assert.equal(replacement.notes, "");
});

test("youth, senior and high blood pressure limits apply during editing", () => {
  const youth = planPreferences({ ...defaultProfile, age: 14, family_role: "youth" });
  assert.deepEqual(editorLimits(youth), { youth: true, maxWeight: 0, maxReps: 15, maxSets: 3 });
  const youthExercises = eligibleCatalog(youth);
  assert.ok(youthExercises.length > 0 && youthExercises.every((item) =>
    item.load_unit === "added_kg" && item.bodyweight_multiplier_male === 0 && item.bodyweight_multiplier_female === 0));
  assert.equal(editorLimits(planPreferences({ ...defaultProfile, age: 65 })).maxSets, 3);
  const restricted = { ...preferences, injuries: ["high_blood_pressure"] };
  assert.equal(editorLimits(restricted).maxSets, 3);
  assert.ok(eligibleCatalog(restricted).every((item) => item.rep_unit !== "seconds"));
});
