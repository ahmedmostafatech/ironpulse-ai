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
