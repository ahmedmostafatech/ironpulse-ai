import assert from "node:assert/strict";
import { test } from "node:test";
import {
  inspectLegacyAppProfile, inspectLegacyDexieProfile, inspectLegacySupabaseProfile,
  type LegacyProfileInspection,
} from "./index";
import type { DomainResult } from "../../core/contracts";

const owner = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
const known = <T>(value: T) => ({ status: "known", value, provenance: { source: "legacy_import", recordedOn: null } });
function value(result: DomainResult<LegacyProfileInspection>): LegacyProfileInspection {
  assert.equal(result.ok, true, result.ok ? undefined : JSON.stringify(result.error));
  if (!result.ok) throw new Error("Expected successful inspection.");
  return result.value;
}
function oldProfile() {
  return { user_id: owner, display_name: "  سلمى  ", family_role: "adult", age: 32,
    height_cm: 170, weight_kg: 68, goal: "strength", days_per_week: 4,
    injuries: ["wrist_pain"], medical_notes: "Avoid painful movement", senior_mode: false,
    theme: "dark", language: "en", onboarding_completed: true };
}

test("explicit AppProfile mapping preserves owner, values, units and uncertain legacy provenance", () => {
  const input = oldProfile();
  const result = value(inspectLegacyAppProfile(input, owner));
  assert.equal(result.source, "app_profile");
  assert.equal(result.profile.userId, owner);
  assert.equal(result.profile.revision, null);
  assert.deepEqual(result.profile.personal.displayName, known("سلمى"));
  assert.deepEqual(result.profile.personal.age, known({ years: 32, asOf: null }));
  assert.deepEqual(result.profile.personal.height, known({ value: 1.7, unit: "m" }));
  assert.deepEqual(result.profile.personal.bodyWeight, known({ value: 68, unit: "kg" }));
  assert.deepEqual(result.profile.personal.preferredLanguage, known("en"));
  assert.deepEqual(result.profile.goals, known([{ kind: "strength", priority: 1 }]));
  assert.deepEqual(result.profile.training.availability, known({ daysPerWeek: 4, weekdays: null,
    preferredSessionDuration: null, schedulingPreference: null }));
  assert.ok(result.diagnostics.some(item => item.code === "legacy_confirmation_required"));
  assert.ok(result.diagnostics.some(item => item.code === "missing_observation_date"));
});

test("missing persisted experience, equipment and availability remain unknown", () => {
  const result = value(inspectLegacyAppProfile({ user_id: owner }, owner));
  assert.deepEqual(result.profile.training, {
    experience: { status: "unknown", reason: "not_provided" },
    environment: { status: "unknown", reason: "not_provided" },
    availability: { status: "unknown", reason: "not_provided" },
  });
  assert.deepEqual(result.profile.constraints, { status: "unknown", reason: "not_provided" });
});

test("legacy numeric defaults are preserved but explicitly flagged as ambiguous", () => {
  const result = value(inspectLegacyAppProfile({ ...oldProfile(), age: 28, height_cm: 175, weight_kg: 75,
    days_per_week: 3, goal: "muscle_gain", injuries: [] }, owner));
  assert.deepEqual(result.profile.personal.age, known({ years: 28, asOf: null }));
  for (const key of ["age", "height_cm", "weight_kg", "days_per_week", "goal", "injuries"]) {
    assert.ok(result.diagnostics.some(item => item.code === "default_ambiguity" && item.path.at(-1) === key));
  }
});

test("request-only equipment, experience and session duration are retained without becoming profile facts", () => {
  const input = { user_id: owner, experience: "advanced", equipment: [], session_minutes: 60,
    metrics: { age: 45 }, extra: { nested: ["keep", 0, false, null] } };
  const result = value(inspectLegacyAppProfile(input, owner));
  assert.deepEqual(result.profile.training.environment, { status: "unknown", reason: "not_provided" });
  assert.deepEqual(result.profile.training.experience, { status: "unknown", reason: "not_provided" });
  assert.deepEqual(result.original, input);
  for (const key of ["experience", "equipment", "session_minutes", "metrics"]) {
    assert.ok(result.diagnostics.some(item => item.path[0] === key && item.code === "unsupported_value"));
  }
  assert.ok(result.diagnostics.some(item => item.path[0] === "extra" && item.code === "unknown_field"));
});

test("unknown legacy goal does not collapse into general fitness", () => {
  const result = value(inspectLegacyAppProfile({ user_id: owner, goal: "hypertrophy" }, owner));
  assert.deepEqual(result.profile.goals, { status: "unknown", reason: "unusable_legacy_value" });
  assert.ok(result.diagnostics.some(item => item.code === "unsupported_value" && item.path[0] === "goal"));
  assert.deepEqual(result.original, { user_id: owner, goal: "hypertrophy" });
});

test("invalid scalar values produce unknown fields, not substitutions or coercions", () => {
  const input = { user_id: owner, age: "32", height_cm: -100, weight_kg: 0, language: "fr",
    family_role: "coach", days_per_week: 9, display_name: " " };
  const result = value(inspectLegacyAppProfile(input, owner));
  for (const field of ["age", "height", "bodyWeight", "preferredLanguage", "familyRole", "displayName"] as const) {
    assert.deepEqual(result.profile.personal[field], { status: "unknown", reason: "unusable_legacy_value" });
  }
  assert.deepEqual(result.profile.training.availability, { status: "unknown", reason: "unusable_legacy_value" });
  assert.deepEqual(result.original, input);
});

test("conflicting age and role preserve age and expose the unresolved original role", () => {
  const input = { user_id: owner, age: 16, family_role: "adult", goal: "fat_loss", days_per_week: 5 };
  const result = value(inspectLegacyAppProfile(input, owner));
  assert.deepEqual(result.profile.personal.age, known({ years: 16, asOf: null }));
  assert.deepEqual(result.profile.personal.familyRole, { status: "unknown", reason: "unusable_legacy_value" });
  assert.deepEqual(result.profile.goals, known([{ kind: "fat_loss", priority: 1 }]));
  assert.deepEqual(result.original, input);
  assert.ok(result.diagnostics.some(item => item.code === "conflicting_sources"));
});

test("Dexie wrapper is explicit and preserves dirty/unknown cache metadata", () => {
  const input = { id: owner, profile: oldProfile(), dirty: true, future: { revision: 10 } };
  const result = value(inspectLegacyDexieProfile(input, owner));
  assert.equal(result.source, "dexie_profile");
  assert.equal(result.profile.revision, null);
  assert.deepEqual(result.original, input);
  assert.ok(result.diagnostics.some(item => item.code === "unknown_field" && item.path[0] === "future"));
});

test("malformed direct and Dexie containers fail with structured errors", () => {
  for (const input of [null, [], "profile", 2]) {
    const result = inspectLegacyAppProfile(input, owner);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, "invalid_input");
  }
  for (const input of [{ id: owner, profile: null }, { id: owner, profile: [] }, { id: owner, profile: oldProfile(), dirty: "yes" }]) {
    const result = inspectLegacyDexieProfile(input, owner);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, "invalid_input");
  }
});

test("all required owner claims must be valid and match the expected owner", () => {
  const cases = [
    inspectLegacyAppProfile({ user_id: other }, owner),
    inspectLegacyDexieProfile({ id: other, profile: oldProfile() }, owner),
    inspectLegacyDexieProfile({ id: owner, profile: { user_id: other } }, owner),
    inspectLegacySupabaseProfile({ profile: { user_id: other } }, owner),
    inspectLegacySupabaseProfile({ profile: { user_id: owner, preferences: { user_id: other } } }, owner),
    inspectLegacySupabaseProfile({ profile: { user_id: owner }, medicalProfile: { user_id: other } }, owner),
    inspectLegacySupabaseProfile({ profile: { user_id: owner }, healthConditions: [{ user_id: other, label: "restriction" }] }, owner),
  ];
  for (const result of cases) {
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, "conflict");
  }
  for (const result of [inspectLegacyAppProfile({}, owner), inspectLegacyAppProfile({ user_id: owner }, "not-a-uuid"),
    inspectLegacySupabaseProfile({ profile: { user_id: owner }, medicalProfile: { injury_notes: "note" } }, owner)]) {
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, "invalid_input");
  }
});

test("Supabase minimal rows map available top-level fields without inventing typed storage facts", () => {
  const input = { profile: { user_id: owner, display_name: "Amina", preferred_language: "en",
    preferred_units: "lb", high_contrast: true, updated_at: "2026-12-01T00:00:00Z", preferences: {} } };
  const result = value(inspectLegacySupabaseProfile(input, owner));
  assert.deepEqual(result.profile.personal.displayName, known("Amina"));
  assert.deepEqual(result.profile.personal.preferredLanguage, known("en"));
  assert.deepEqual(result.profile.personal.measurementSystem, { status: "unknown", reason: "not_provided" });
  assert.deepEqual(result.profile.personal.age, { status: "unknown", reason: "not_provided" });
  assert.equal(result.profile.revision, null);
  assert.deepEqual(result.original, input);
  assert.ok(result.diagnostics.some(item => item.path.at(-1) === "preferred_units" && item.code === "unsupported_value"));
});

test("conflicting Supabase duplicated fields stay unresolved rather than selecting precedence", () => {
  const input = { profile: { user_id: owner, display_name: "Top", preferred_language: "en",
    preferences: { user_id: owner, display_name: "Nested", language: "ar" } } };
  const result = value(inspectLegacySupabaseProfile(input, owner));
  assert.deepEqual(result.profile.personal.displayName, { status: "unknown", reason: "unusable_legacy_value" });
  assert.deepEqual(result.profile.personal.preferredLanguage, { status: "unknown", reason: "unusable_legacy_value" });
  assert.equal(result.diagnostics.filter(item => item.code === "conflicting_sources").length, 2);
  assert.deepEqual(result.original, input);
});

test("matching normalized duplicates can be represented and null row display name does not erase preferences", () => {
  const result = value(inspectLegacySupabaseProfile({ profile: { user_id: owner, display_name: " Amina ",
    preferred_language: "ar", preferences: { display_name: "Amina", language: "ar" } } }, owner));
  assert.deepEqual(result.profile.personal.displayName, known("Amina"));
  assert.equal(result.diagnostics.some(item => item.code === "conflicting_sources"), false);
  const nullable = value(inspectLegacySupabaseProfile({ profile: { user_id: owner, display_name: null,
    preferences: { display_name: "Amina" } } }, owner));
  assert.deepEqual(nullable.profile.personal.displayName, known("Amina"));
});

test("conflicting high contrast and Senior Mode remain preserved presentation metadata", () => {
  const input = { profile: { user_id: owner, high_contrast: true, preferences: { senior_mode: false } } };
  const result = value(inspectLegacySupabaseProfile(input, owner));
  assert.ok(result.diagnostics.some(item => item.code === "conflicting_sources" && item.path.at(-1) === "high_contrast"));
  assert.deepEqual(result.profile.personal.familyRole, { status: "unknown", reason: "not_provided" });
  assert.deepEqual(result.original, input);
});

test("health tables map reported restrictions without claiming verification or medical clearance", () => {
  const input = { profile: { user_id: owner, preferences: { injuries: ["high_blood_pressure"] } },
    medicalProfile: { user_id: owner, movement_restrictions: ["No painful overhead movement"], injury_notes: "Wrist discomfort",
      coaching_notes: "Professional advice reported by user", verified: true },
    healthConditions: [{ user_id: owner, label: "Reported condition", condition_code: "reported_code",
      affected_area: "shoulder", status: "managed", severity: "mild", notes: "Keep this note" }] };
  const result = value(inspectLegacySupabaseProfile(input, owner));
  assert.equal(result.profile.constraints.status, "known");
  if (result.profile.constraints.status !== "known") return;
  assert.equal(result.profile.constraints.value.length, 5);
  for (const restriction of result.profile.constraints.value) assert.deepEqual(restriction.evidence, { kind: "user_reported" });
  assert.ok(result.profile.constraints.value.some(item => item.kind === "health_restriction" && item.code === "high_blood_pressure"));
  assert.deepEqual(result.original, input);
  assert.ok(result.diagnostics.some(item => item.path.at(-1) === "verified" && item.code === "unknown_field"));
});

test("absent/null health sources and empty table queries do not assert no restrictions", () => {
  for (const extras of [{}, { medicalProfile: null }, { healthConditions: [] },
    { medicalProfile: { user_id: owner, movement_restrictions: [], injury_notes: null, coaching_notes: "" }, healthConditions: [] }]) {
    const result = value(inspectLegacySupabaseProfile({ profile: { user_id: owner, preferences: { medical_notes: "" } }, ...extras }, owner));
    assert.deepEqual(result.profile.constraints, { status: "unknown", reason: "not_provided" });
  }
});

test("malformed restriction fields never become an empty cleared list", () => {
  for (const fields of [{ injuries: "none" }, { injuries: [true] }, { medical_notes: 5 }]) {
    const result = value(inspectLegacyAppProfile({ user_id: owner, ...fields }, owner));
    assert.deepEqual(result.profile.constraints, { status: "unknown", reason: "unusable_legacy_value" });
  }
  const result = value(inspectLegacySupabaseProfile({ profile: { user_id: owner },
    healthConditions: [{ user_id: owner, label: "Valid description", status: "cleared" }] }, owner));
  assert.deepEqual(result.profile.constraints, { status: "unknown", reason: "unusable_legacy_value" });
});

test("malformed Supabase containers fail rather than masquerading as absent tables", () => {
  for (const input of [{ profile: [] }, { profile: { user_id: owner, preferences: [] } },
    { profile: { user_id: owner, preferences: null } }, { profile: { user_id: owner }, medicalProfile: [] },
    { profile: { user_id: owner }, healthConditions: {} }, { profile: { user_id: owner }, healthConditions: [null] }]) {
    const result = inspectLegacySupabaseProfile(input, owner);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, "invalid_input");
  }
});

test("source snapshots are detached and input objects are never modified", () => {
  const input = { ...oldProfile(), extra: { nested: ["original"] } };
  const before = structuredClone(input);
  const result = value(inspectLegacyAppProfile(input, owner));
  assert.deepEqual(input, before);
  input.extra.nested[0] = "changed";
  assert.deepEqual(result.original, before);
});

test("non-JSON, cyclic, sparse, accessor and over-deep data fail safely", () => {
  const cyclic: Record<string, unknown> = { user_id: owner }; cyclic.self = cyclic;
  const accessor = { user_id: owner, get extra() { throw new Error("Must never execute getter"); } };
  const deep: Record<string, unknown> = { user_id: owner }; let cursor = deep;
  const customArray: unknown[] = [];
  Object.defineProperty(customArray, "999999999999", { value: "cannot silently discard", enumerable: true });
  for (let index = 0; index < 70; index++) { const next = {}; cursor.next = next; cursor = next; }
  for (const input of [cyclic, accessor, deep, { user_id: owner, extra: undefined }, { user_id: owner, extra: new Date() },
    { user_id: owner, extra: NaN }, { user_id: owner, extra: Infinity }, { user_id: owner, extra: BigInt(1) },
    { user_id: owner, extra: new Array(2) }, { user_id: owner, extra: customArray }]) {
    const result = inspectLegacyAppProfile(input, owner);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, "invalid_input");
  }
});
