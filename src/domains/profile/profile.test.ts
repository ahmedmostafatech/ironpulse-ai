import assert from "node:assert/strict";
import { test } from "node:test";
import { assessPersonalizationInputs, createUserProfile, userProfileSchema } from "./index";

const owner = "10000000-0000-4000-8000-000000000001";
const known = <T>(value: T) => ({ status: "known" as const, value,
  provenance: { source: "user_reported" as const, recordedOn: "2026-12-16" } });

function completeInput() {
  return {
    userId: owner,
    personal: {
      displayName: known("  سلمى  "),
      age: known({ years: 32, asOf: "2026-12-16" }),
      height: known({ value: 1.7, unit: "m" }),
      bodyWeight: known({ value: 68, unit: "kg" }),
      preferredLanguage: known("ar"),
      measurementSystem: known("metric"),
      timeZone: known("Africa/Cairo"),
      familyRole: known("adult"),
    },
    training: {
      experience: known("advanced"),
      environment: known({ kind: "home_gym", equipment: ["  Dumbbell ", "Pull_Up Bar"] }),
      availability: known({ daysPerWeek: 3, weekdays: [1, 3, 5], preferredSessionDuration: { value: 2_700, unit: "s" }, schedulingPreference: "fixed_days" }),
    },
    goals: known([{ kind: "strength", priority: 1 }, { kind: "endurance", priority: 2 }]),
    constraints: known([]),
  };
}

test("valid explicit profile normalizes text/equipment without changing choices or source input", () => {
  const input = completeInput();
  const original = structuredClone(input);
  const result = createUserProfile(input);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.schemaVersion, 1);
  assert.equal(result.value.revision, null);
  assert.deepEqual(result.value.personal.displayName, known("سلمى"));
  assert.deepEqual(result.value.training.environment, known({ kind: "home_gym", equipment: ["dumbbell", "pull-up-bar"] }));
  assert.deepEqual(result.value.training.experience, known("advanced"));
  assert.deepEqual(input, original);
  assert.deepEqual(userProfileSchema.parse(result.value), result.value);
  assert.equal(assessPersonalizationInputs(result.value).ok, true);
});

test("minimal profile keeps experience, equipment, availability and health context explicitly unknown", () => {
  const result = createUserProfile({ userId: owner });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  for (const field of Object.values(result.value.training)) assert.deepEqual(field, { status: "unknown", reason: "not_provided" });
  assert.deepEqual(result.value.goals, { status: "unknown", reason: "not_provided" });
  assert.deepEqual(result.value.constraints, { status: "unknown", reason: "not_provided" });
  assert.equal(result.value.personal.age.status, "unknown");
  const readiness = assessPersonalizationInputs(result.value);
  assert.equal(readiness.ok, false);
  if (readiness.ok) return;
  assert.equal(readiness.error.code, "missing_information");
  assert.ok(readiness.error.issues?.some(issue => issue.path.join(".") === "training.experience"));
  assert.ok(readiness.error.issues?.some(issue => issue.path.join(".") === "training.environment"));
});

test("bodyweight-only, explicit gym inventory, unknown inventory and empty inventory remain distinct", () => {
  for (const value of [
    { kind: "bodyweight_only" },
    { kind: "full_gym", equipment: ["barbell", "bench"] },
    { kind: "full_gym", equipment: null },
    { kind: "home_gym", equipment: [] },
  ]) {
    const result = createUserProfile({ userId: owner, training: { environment: known(value) } });
    assert.equal(result.ok, true);
    if (result.ok) assert.deepEqual(result.value.training.environment, known(value));
  }
  assert.equal(createUserProfile({ userId: owner, training: { environment: known({ kind: "custom", equipment: [] }) } }).ok, false);
});

test("missing availability differs from zero available days and partially supplied availability", () => {
  for (const value of [
    { daysPerWeek: 0, weekdays: [], preferredSessionDuration: null, schedulingPreference: "flexible" },
    { daysPerWeek: 4, weekdays: null, preferredSessionDuration: null, schedulingPreference: null },
  ]) {
    const result = createUserProfile({ userId: owner, training: { availability: known(value) } });
    assert.equal(result.ok, true);
    if (result.ok) assert.deepEqual(result.value.training.availability, known(value));
  }
});

test("multiple goals preserve supplied priorities and reject duplicates", () => {
  const input = completeInput();
  const result = createUserProfile(input);
  assert.equal(result.ok, true);
  if (result.ok) assert.deepEqual(result.value.goals, input.goals);
  for (const value of [[], [{ kind: "strength", priority: 1 }, { kind: "strength", priority: 2 }], [{ kind: "strength", priority: 1 }, { kind: "endurance", priority: 1 }]]) {
    assert.equal(createUserProfile({ userId: owner, goals: known(value) }).ok, false);
  }
});

test("malformed data is rejected without numeric coercion, enum fallback, or unknown-key stripping", () => {
  const cases: unknown[] = [null, [], "profile", { userId: owner, training: null },
    { userId: owner, extra: true }, { userId: owner, personal: { displayName: null } },
    { userId: owner, training: { experience: known("expert") } },
    { userId: owner, personal: { age: known({ years: "32", asOf: null }) } },
    { userId: owner, personal: { age: known({ years: -1, asOf: null }) } },
    { userId: owner, personal: { age: known({ years: 121, asOf: null }) } },
    { userId: owner, personal: { age: known({ years: 32.5, asOf: null }) } },
    { userId: owner, personal: { height: known({ value: NaN, unit: "m" }) } },
    { userId: owner, personal: { height: known({ value: 175, unit: "cm" }) } },
    { userId: owner, personal: { bodyWeight: known({ value: Infinity, unit: "kg" }) } },
    { userId: owner, personal: { bodyWeight: known({ value: 0, unit: "kg" }) } },
    { userId: owner, personal: { preferredLanguage: known("fr") } },
    { userId: owner, personal: { timeZone: known("not/a-timezone") } },
    { userId: owner, personal: { age: known({ years: 32, asOf: "2026-02-30" }) } },
    { userId: owner, training: { experience: { status: "unknown", reason: "not_provided", value: "beginner" } } },
  ];
  for (const input of cases) {
    const result = createUserProfile(input);
    assert.equal(result.ok, false, JSON.stringify(input));
    if (!result.ok) {
      assert.equal(result.error.code, "invalid_input");
      assert.ok(result.error.issues?.length);
    }
  }
});

test("normalization is idempotent and valid language/units preferences remain explicit", () => {
  const input = completeInput();
  const result = createUserProfile({ ...input, personal: { ...input.personal, preferredLanguage: known("en"), measurementSystem: known("imperial") } });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(createUserProfile(result.value), result);
  assert.deepEqual(result.value.personal.preferredLanguage, known("en"));
  assert.deepEqual(result.value.personal.measurementSystem, known("imperial"));
});

test("inconsistent age/role is reported, without silently changing age, goal, or role", () => {
  const input = { userId: owner, personal: { age: known({ years: 16, asOf: null }), familyRole: known("adult") }, goals: known([{ kind: "fat_loss", priority: 1 }]) };
  const before = structuredClone(input);
  const result = createUserProfile(input);
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.error.issues?.some(issue => issue.path.join(".") === "personal.familyRole"));
  assert.deepEqual(input, before);
  // Representation is not a youth training/nutrition permission decision.
  assert.equal(createUserProfile({ ...input, personal: { ...input.personal, familyRole: known("youth") } }).ok, true);
});

test("availability rejects contradictions, duplicates, invalid duration, and entirely absent known values", () => {
  const baseline = { daysPerWeek: 3, weekdays: [1, 3, 5], preferredSessionDuration: { value: 2_700, unit: "s" }, schedulingPreference: "fixed_days" };
  const invalid = [
    { ...baseline, daysPerWeek: 4 }, { ...baseline, weekdays: [1, 1, 5] },
    { ...baseline, weekdays: [0, 2, 4] }, { ...baseline, weekdays: null },
    { ...baseline, preferredSessionDuration: { value: 0, unit: "s" } },
    { ...baseline, preferredSessionDuration: { value: 90_000, unit: "s" } },
    { daysPerWeek: null, weekdays: null, preferredSessionDuration: null, schedulingPreference: null },
  ];
  for (const value of invalid) assert.equal(createUserProfile({ userId: owner, training: { availability: known(value) } }).ok, false);
});

test("equipment normalization detects aliases that become duplicates", () => {
  assert.equal(createUserProfile({ userId: owner, training: { environment: known({ kind: "custom", equipment: ["Pull Up Bar", "pull_up_bar"] }) } }).ok, false);
});

test("self-reports and documented professional sources are structurally distinct", () => {
  const constraint = { kind: "exercise_limitation", description: "  Avoid overhead movement  ", code: null, affectedArea: "shoulder", status: "active", evidence: { kind: "user_reported" } };
  const result = createUserProfile({ userId: owner, constraints: known([constraint]) });
  assert.equal(result.ok, true);
  if (result.ok && result.value.constraints.status === "known") {
    assert.equal(result.value.constraints.value[0].description, "Avoid overhead movement");
    assert.deepEqual(result.value.constraints.value[0].evidence, { kind: "user_reported" });
  }
  assert.equal(createUserProfile({ userId: owner, constraints: known([{ ...constraint, evidence: { kind: "professional_record" } }]) }).ok, false);
  assert.equal(createUserProfile({ userId: owner, constraints: known([{ ...constraint, evidence: { kind: "professional_record", reference: "record-12", issuer: "Clinic", recordedOn: "2026-12-01" } }]) }).ok, true);
  assert.equal(createUserProfile({ userId: owner, constraints: known([{ ...constraint, kind: "diagnosis" }]) }).ok, false);
});

test("equipment limitations require an explicit inventory", () => {
  const base = { kind: "equipment_limitation", description: "No barbell access", code: null, affectedArea: null, status: "active", evidence: { kind: "user_reported" } };
  assert.equal(createUserProfile({ userId: owner, constraints: known([{ ...base, excludedEquipment: ["barbell"] }]) }).ok, true);
  assert.equal(createUserProfile({ userId: owner, constraints: known([base]) }).ok, false);
});

test("personalization reports unknown gym inventory, partial availability, and legacy confirmation separately", () => {
  const input = completeInput();
  const result = assessPersonalizationInputs({ ...input, training: {
    ...input.training,
    experience: { ...known("advanced"), provenance: { source: "legacy_import", recordedOn: null } },
    environment: known({ kind: "full_gym", equipment: null }),
    availability: known({ daysPerWeek: null, weekdays: [1, 3, 5], preferredSessionDuration: null, schedulingPreference: "flexible" }),
  } });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error.code, "missing_information");
  assert.deepEqual(result.error.issues?.map(issue => issue.code).sort(), ["confirmation_required", "inventory_unknown", "not_provided", "not_provided"].sort());
});

test("an undated age remains representable but needs a date before personalization", () => {
  const input = completeInput();
  const profile = createUserProfile({ ...input, personal: { ...input.personal, age: known({ years: 32, asOf: null }) } });
  assert.equal(profile.ok, true);
  if (!profile.ok) return;
  const result = assessPersonalizationInputs(profile.value);
  assert.equal(result.ok, false);
  if (!result.ok) assert.deepEqual(result.error.issues?.map(issue => issue.path), [["personal", "age", "asOf"]]);
});

test("numeric and provenance validation rejects malformed supplied profile facts", () => {
  const cases = [
    { userId: owner, revision: 1.5 },
    { userId: owner, personal: { height: known({ value: 0, unit: "m" }) } },
    { userId: owner, personal: { height: known({ value: 3.01, unit: "m" }) } },
    { userId: owner, personal: { displayName: { ...known("Name"), provenance: { source: "measured_by_ai", recordedOn: null } } } },
    { userId: owner, personal: { displayName: { ...known("Name"), provenance: { source: "user_reported", recordedOn: "2026-02-29" } } } },
    { userId: owner, training: { availability: known({ daysPerWeek: 8, weekdays: null, preferredSessionDuration: null, schedulingPreference: null }) } },
  ];
  for (const input of cases) assert.equal(createUserProfile(input).ok, false);
});
