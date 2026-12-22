import assert from "node:assert/strict";
import test from "node:test";
import {
  bodyWeightKgSchema,
  bodyWeightToKilograms,
  calendarDateSchema,
  canonicalInstantSchema,
  canonicalDistanceSchema,
  canonicalDurationSchema,
  canonicalWeightSchema,
  checkRevision,
  compareRevisions,
  distanceToMetres,
  domainFailure,
  domainSuccess,
  durationToSeconds,
  energyToKilocalories,
  entityIdSchema,
  exerciseIdSchema,
  instantSchema,
  kilogramsSchema,
  kilocaloriesSchema,
  metresSchema,
  millilitresSchema,
  mutationIdSchema,
  planIdSchema,
  repetitionsSchema,
  revisionSchema,
  secondsSchema,
  sessionIdSchema,
  setsSchema,
  userIdSchema,
  volumeToMillilitres,
  weightToKilograms,
  type DomainErrorCode,
  type DomainResult,
  type Kilograms,
  type Metres,
  type MutationId,
  type PlanId,
  type Repetitions,
  type Sets,
  type UserId,
} from "./index";

const uuid = "A0000000-0000-4000-8000-000000000001";

function valueOf<T>(result: DomainResult<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  assert.equal(result.ok, true);
  return result.value;
}

test("UUID identity boundaries validate and normalize without accepting arbitrary text", () => {
  for (const schema of [userIdSchema, entityIdSchema, planIdSchema, sessionIdSchema, mutationIdSchema]) {
    assert.equal(schema.parse(uuid), uuid.toLowerCase());
    for (const input of ["", "not-a-uuid", " squat ", 42, null, undefined]) {
      assert.equal(schema.safeParse(input).success, false);
    }
  }
});

test("catalog exercise identity is a strict stable slug, separate from name lookup", () => {
  assert.equal(exerciseIdSchema.parse("trap-bar-deadlift"), "trap-bar-deadlift");
  for (const input of ["Trap Bar Deadlift", " trap-bar-deadlift", "trap_bar", "-squat", "squat--jump", "", 1]) {
    assert.equal(exerciseIdSchema.safeParse(input).success, false);
  }
});

test("revisions compare exactly and return a conflict for either stale direction", () => {
  const zero = revisionSchema.parse(0);
  const one = revisionSchema.parse(1);
  assert.equal(compareRevisions(zero, one), -1);
  assert.equal(compareRevisions(one, zero), 1);
  assert.equal(compareRevisions(one, one), 0);
  assert.equal(valueOf(checkRevision(one, one)), one);
  for (const result of [checkRevision(zero, one), checkRevision(one, zero)]) {
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.code, "conflict");
      assert.equal(result.error.issues?.[0].code, "revision_mismatch");
      assert.deepEqual(result.error.issues?.[0].path, ["revision"]);
    }
  }
});

test("revision schema rejects fractions, unsafe numbers and implicit coercion", () => {
  assert.equal(revisionSchema.parse(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
  for (const input of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, "1", null]) {
    assert.equal(revisionSchema.safeParse(input).success, false);
  }
});

test("domain results retain distinct machine-readable failure categories", () => {
  assert.deepEqual(domainSuccess({ id: "sample" }), { ok: true, value: { id: "sample" } });
  const codes: DomainErrorCode[] = [
    "invalid_input", "missing_information", "conflict", "unsupported", "unexpected_failure",
  ];
  for (const code of codes) {
    const error = { code, message: "Cannot complete this operation.", issues: [{ code: "field_required", path: ["input", 0], message: "Provide this field." }] };
    assert.deepEqual(domainFailure(error), { ok: false, error });
  }
});

test("unit magnitudes reject nonfinite, negative and unsafe values without coercion", () => {
  const schemas = [kilogramsSchema, metresSchema, secondsSchema, kilocaloriesSchema, millilitresSchema];
  for (const schema of schemas) {
    assert.equal(schema.parse(0), 0);
    assert.equal(schema.parse(1.25), 1.25);
    for (const input of [-1, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, "75", null]) {
      assert.equal(schema.safeParse(input).success, false);
    }
  }
  assert.equal(bodyWeightKgSchema.safeParse(0).success, false);
  assert.equal(bodyWeightKgSchema.parse(75.5), 75.5);
});

test("counts permit recorded zero but reject fractional or unsafe counts", () => {
  for (const schema of [repetitionsSchema, setsSchema]) {
    assert.equal(schema.parse(0), 0);
    assert.equal(schema.parse(12), 12);
    for (const input of [-1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1, "12"]) {
      assert.equal(schema.safeParse(input).success, false);
    }
  }
});

test("canonical quantity objects enforce their literal units and reject additional fields", () => {
  assert.deepEqual(canonicalWeightSchema.parse({ value: 75, unit: "kg" }), { value: 75, unit: "kg" });
  assert.deepEqual(canonicalDistanceSchema.parse({ value: 1.75, unit: "m" }), { value: 1.75, unit: "m" });
  assert.deepEqual(canonicalDurationSchema.parse({ value: 2_700, unit: "s" }), { value: 2_700, unit: "s" });
  assert.equal(canonicalWeightSchema.safeParse({ value: 75, unit: "lb" }).success, false);
  assert.equal(canonicalDistanceSchema.safeParse({ value: 175, unit: "cm" }).success, false);
  assert.equal(canonicalDurationSchema.safeParse({ value: 45, unit: "min" }).success, false);
  assert.equal(canonicalWeightSchema.safeParse({ value: 75, unit: "kg", display: "75 kg" }).success, false);
});

test("weight conversions use exact defined factors and preserve precision", () => {
  assert.equal(valueOf(weightToKilograms({ value: 75, unit: "kg" })), 75);
  assert.equal(valueOf(weightToKilograms({ value: 1, unit: "lb" })), 0.45359237);
  assert.ok(Math.abs(valueOf(bodyWeightToKilograms({ value: 165, unit: "lb" })) - 74.84274105) < 1e-10);
  assert.equal(bodyWeightToKilograms({ value: 0, unit: "kg" }).ok, false);
});

test("distance, duration, energy and volume convert to canonical values", () => {
  assert.equal(valueOf(distanceToMetres({ value: 175, unit: "cm" })), 1.75);
  assert.equal(valueOf(distanceToMetres({ value: 2, unit: "km" })), 2_000);
  assert.equal(valueOf(distanceToMetres({ value: 1, unit: "ft" })), 0.3048);
  assert.equal(valueOf(durationToSeconds({ value: 45, unit: "min" })), 2_700);
  assert.equal(valueOf(durationToSeconds({ value: 1.5, unit: "h" })), 5_400);
  assert.ok(Math.abs(valueOf(energyToKilocalories({ value: 418.4, unit: "kJ" })) - 100) < 1e-10);
  assert.equal(valueOf(volumeToMillilitres({ value: 2.5, unit: "l" })), 2_500);
});

test("quantity conversion rejects invalid shapes, extra fields, units and overflow", () => {
  const converters = [weightToKilograms, distanceToMetres, durationToSeconds, energyToKilocalories, volumeToMillilitres];
  for (const convert of converters) {
    for (const input of [null, "75 kg", { value: "75", unit: "kg" }, { value: 2, unit: "unknown" }, { value: -1, unit: "kg" }]) {
      const result = convert(input);
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.error.code, "invalid_input");
        assert.ok(result.error.issues?.length);
      }
    }
  }
  assert.equal(weightToKilograms({ value: 1, unit: "kg", display: "1 kg" }).ok, false);
  assert.equal(durationToSeconds({ value: Number.MAX_SAFE_INTEGER, unit: "h" }).ok, false);
  assert.equal(distanceToMetres({ value: Number.MAX_SAFE_INTEGER, unit: "km" }).ok, false);
  assert.equal(volumeToMillilitres({ value: Number.MAX_SAFE_INTEGER, unit: "l" }).ok, false);
});

test("calendar dates validate Gregorian days without consulting a clock or timezone", () => {
  assert.equal(calendarDateSchema.parse("2000-02-29"), "2000-02-29");
  assert.equal(calendarDateSchema.parse("0001-01-01"), "0001-01-01");
  for (const input of ["1900-02-29", "2026-02-30", "2026-13-01", "2026-1-1", "0000-01-01", "2026-12-16T00:00:00Z", null]) {
    assert.equal(calendarDateSchema.safeParse(input).success, false);
  }
});

test("instants require an offset and normalize equivalent timestamps to UTC", () => {
  assert.equal(instantSchema.parse("2026-12-16T12:30:00+02:00"), "2026-12-16T10:30:00.000Z");
  assert.equal(instantSchema.parse("2026-12-16T10:30:00Z"), "2026-12-16T10:30:00.000Z");
  for (const input of ["2026-12-16", "2026-12-16T12:30:00", "2026-02-30T12:30:00Z", "not-a-date", null]) {
    assert.equal(instantSchema.safeParse(input).success, false);
  }
});

test("shared instants bound both input and normalized UTC years", () => {
  for (const value of ["0001-01-01T00:00:00.000Z", "9999-12-31T23:59:59.999Z"]) {
    assert.equal(instantSchema.parse(value), value);
    assert.equal(canonicalInstantSchema.parse(value), value);
  }
  assert.equal(instantSchema.parse("0001-01-01T01:00:00+01:00"), "0001-01-01T00:00:00.000Z");
  assert.equal(instantSchema.parse("9999-12-31T22:59:59.999-01:00"), "9999-12-31T23:59:59.999Z");
  for (const value of ["0000-01-01T00:00:00.000Z", "+010000-01-01T00:00:00.000Z",
    "-000001-01-01T00:00:00.000Z", "0001-01-01T00:00:00+00:01", "9999-12-31T23:59:59-00:01",
    "2026-12-16T12:30:00+24:00"]) {
    assert.equal(instantSchema.safeParse(value).success, false, value);
    assert.equal(canonicalInstantSchema.safeParse(value).success, false, value);
  }
});

test("canonical persisted instants validate exact spelling without rewriting payloads", () => {
  const canonical = "2026-12-16T10:30:00.000Z";
  assert.equal(canonicalInstantSchema.parse(canonical), canonical);
  for (const value of ["2026-12-16T12:30:00+02:00", "2026-12-16T10:30:00Z",
    "2026-12-16T10:30:00.000+00:00", "2026-12-16T10:30:00.0000Z",
    "2026-02-30T10:30:00.000Z", "2026-12-16T10:30:00.000"]) {
    assert.equal(canonicalInstantSchema.safeParse(value).success, false, value);
  }
});

// These assertions are checked by tsc. They intentionally do not run at runtime.
function compileTimeIdentityAndUnitSafety(user: UserId, plan: PlanId, mutation: MutationId, mass: Kilograms, distance: Metres, reps: Repetitions, sets: Sets) {
  // @ts-expect-error A plan ID does not identify an authenticated owner.
  const invalidOwner: UserId = plan;
  // @ts-expect-error A user ID cannot identify a plan.
  const invalidPlan: PlanId = user;
  // @ts-expect-error A mutation ID cannot identify a plan.
  const invalidMutation: PlanId = mutation;
  // @ts-expect-error Unvalidated strings do not enter identity contracts.
  const invalidString: UserId = "a0000000-0000-4000-8000-000000000001";
  // @ts-expect-error Metres cannot enter kilogram calculations.
  const invalidMass: Kilograms = distance;
  // @ts-expect-error Kilograms cannot enter distance calculations.
  const invalidDistance: Metres = mass;
  // @ts-expect-error Sets and repetitions have distinct semantics.
  const invalidRepetitions: Repetitions = sets;
  // @ts-expect-error Repetitions and sets have distinct semantics.
  const invalidSets: Sets = reps;
  return [invalidOwner, invalidPlan, invalidMutation, invalidString, invalidMass, invalidDistance, invalidRepetitions, invalidSets];
}
void compileTimeIdentityAndUnitSafety;
