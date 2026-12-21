import assert from "node:assert/strict";
import { test } from "node:test";
import { trainingContextFromLegacyAppProfile, trainingContextFromPlanInput, trainingContextFromStoredPlan, trainingContextFromWorkout } from "./adapters";
import { defaultProfile } from "@/lib/app/types";

test("omitted equipment remains unknown while explicit inventory remains user reported", () => {
  const base = {
    metrics: { age: 30, height_cm: 175, weight_kg: 75, experience: "beginner" as const },
    goal: "strength" as const,
    family_role: "adult" as const,
    injuries: [], medical_notes: "", days_per_week: 3, language: "en" as const,
  };
  assert.deepEqual(trainingContextFromPlanInput(base).environment, { status: "unknown", reason: "not_provided" });
  const known = trainingContextFromPlanInput({ ...base, equipment: ["Dumbbells", "Bench"] });
  assert.deepEqual(known.environment, {
    status: "known",
    value: { kind: "custom", equipment: ["dumbbells", "bench"] },
    provenance: { source: "user_reported", recordedOn: null },
  });
});

test("stored plan context round-trips and newly reported legacy restrictions stay visible", () => {
  const input = {
    metrics: { age: 30, height_cm: 175, weight_kg: 75, experience: "beginner" as const },
    goal: "strength" as const,
    family_role: "adult" as const,
    injuries: [], medical_notes: "", equipment: ["dumbbells"], days_per_week: 3, language: "en" as const,
  };
  const context = trainingContextFromPlanInput(input);
  const stored = trainingContextFromStoredPlan({ profile: { training_context: context } });
  assert.deepEqual(stored, context);

  const overlaid = trainingContextFromWorkout({ profile: { training_context: context } }, {
    ...defaultProfile,
    injuries: ["high_blood_pressure"],
  });
  assert.equal(overlaid.constraints.status, "known");
  if (overlaid.constraints.status === "known") {
    assert.equal(overlaid.constraints.provenance.source, "legacy_import");
    assert.ok(overlaid.constraints.value.some(item => item.code === "high_blood_pressure"));
  }
});

test("legacy age and role retain safety meaning but require confirmation", () => {
  const context = trainingContextFromLegacyAppProfile({ ...defaultProfile, age: 16, family_role: "youth" });
  assert.equal(context.age.status, "known");
  assert.equal(context.familyRole.status, "known");
  if (context.age.status === "known" && context.familyRole.status === "known") {
    assert.equal(context.age.provenance.source, "legacy_import");
    assert.equal(context.familyRole.provenance.source, "legacy_import");
  }
  assert.equal(context.environment.status, "unknown");
  assert.equal(context.experience.status, "unknown");
});
