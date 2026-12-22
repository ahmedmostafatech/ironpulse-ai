import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mealTimeInput,
  mealTimeToInstant,
  mealTimeForEdit,
} from "./time-input";

test("meal wall time uses the selected zone across calendar boundaries", () => {
  assert.equal(
    mealTimeToInstant("2026-12-22T00:30", "Africa/Cairo"),
    "2026-12-21T22:30:00.000Z",
  );
  assert.equal(
    mealTimeInput("2026-12-21T22:30:00.000Z", "Africa/Cairo"),
    "2026-12-22T00:30",
  );
  assert.equal(
    mealTimeToInstant("2026-12-22T00:30", "Asia/Kathmandu"),
    "2026-12-21T18:45:00.000Z",
  );
});
test("ambiguous and nonexistent DST times require an explicit unambiguous choice", () => {
  assert.throws(
    () => mealTimeToInstant("2026-03-08T02:30", "America/New_York"),
    /nonexistent/,
  );
  assert.throws(
    () => mealTimeToInstant("2026-11-01T01:30", "America/New_York"),
    /ambiguous/,
  );
  assert.equal(
    mealTimeToInstant("2026-11-01T03:30", "America/New_York"),
    "2026-11-01T08:30:00.000Z",
  );
});
test("invalid wall-clock dates and zones do not silently normalize", () => {
  assert.throws(() => mealTimeToInstant("2026-02-30T10:00", "UTC"));
  assert.throws(() => mealTimeToInstant("2026-12-22T10:00", "Invalid/Zone"));
  assert.throws(() => mealTimeToInstant("", "UTC"));
});

test("quantity and metadata edits preserve exact historical instants including DST folds", () => {
  const existing = {
    occurredAt: "2026-11-01T05:30:42.123Z",
    timeZone: "America/New_York",
  };
  assert.equal(
    mealTimeForEdit("2026-11-01T01:30", existing.timeZone, existing),
    existing.occurredAt,
  );
  assert.equal(
    mealTimeForEdit("2026-11-01T03:30", existing.timeZone, existing),
    "2026-11-01T08:30:00.000Z",
  );
  assert.throws(
    () => mealTimeForEdit("2026-11-01T01:30", existing.timeZone),
    /ambiguous/,
  );
});

test("meal wall clocks and formatting enforce supported years and explicit instants", () => {
  for (const value of ["0001-01-01T00:00", "0999-12-31T23:59", "9999-12-31T23:59"]) {
    const instant = `${value}:00.000Z`;
    assert.equal(mealTimeToInstant(value, "UTC"), instant);
    assert.equal(mealTimeInput(instant, "UTC"), value);
  }
  assert.equal(mealTimeInput("2026-12-22T12:00:00+02:00", "UTC"), "2026-12-22T10:00");
  for (const value of ["0000-01-01T00:00", "+010000-01-01T00:00", "2026-02-30T10:00"]) {
    assert.throws(() => mealTimeToInstant(value, "UTC"), /invalid_meal_time/);
  }
  for (const value of ["+010000-01-01T00:00:00.000Z", "0000-01-01T00:00:00.000Z",
    "2026-02-30T10:00:00Z", "2026-12-22T10:00:00"]) {
    assert.throws(() => mealTimeInput(value, "UTC"), /invalid_meal_time/);
  }
});

test("meal wall clocks reject UTC or displayed-date overflow across year boundaries", () => {
  assert.throws(() => mealTimeToInstant("0001-01-01T00:00", "Etc/GMT-1"), /invalid_meal_time/);
  assert.throws(() => mealTimeToInstant("9999-12-31T23:59", "Etc/GMT+1"), /invalid_meal_time/);
  assert.throws(() => mealTimeInput("0001-01-01T00:00:00.000Z", "Etc/GMT+1"), /invalid_meal_time/);
  assert.throws(() => mealTimeInput("9999-12-31T23:59:59.999Z", "Etc/GMT-1"), /invalid_meal_time/);
});
