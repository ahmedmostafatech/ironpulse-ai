import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyWorkoutSessionOperation,
  createInitialWorkoutSessionState,
  validateWorkoutPrescriptionSnapshot,
  type WorkoutPrescriptionSnapshot,
  type WorkoutSessionOperation,
  type WorkoutSessionOperationRecord,
  type WorkoutSessionState,
} from "./index";

const id = (value: number) => `10000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const time = (second = 0) => `2026-12-21T10:00:${String(second).padStart(2, "0")}.000Z`;
const snapshot: WorkoutPrescriptionSnapshot = {
  schemaVersion: 1, sessionId: id(1), sourcePlanId: id(2), sourcePlanUpdatedAt: time(),
  title: "A session", dayNumber: 1, createdAt: time(),
  exercises: [{
    executionId: id(3), exerciseId: id(4), exerciseSlug: "barbell-bench-press",
    name: { en: "Bench Press", ar: null }, targetMuscles: ["Chest"], repetitionUnit: "repetitions",
    loadUnit: "kg", prescribedLoadKg: 40, sets: [{ id: id(5), number: 1 }, { id: id(6), number: 2 }],
    repetitions: { min: 8, max: 12, unit: "repetitions" }, restSeconds: 90, notes: null,
  }, {
    executionId: id(7), exerciseId: id(8), exerciseSlug: "plank", name: { en: "Plank", ar: null },
    targetMuscles: ["Core"], repetitionUnit: "seconds", loadUnit: null, prescribedLoadKg: null,
    sets: [{ id: id(9), number: 1 }], repetitions: { min: 20, max: 40, unit: "seconds" }, restSeconds: 45, notes: null,
  }],
};
const owner = id(10);
function operation<T extends Exclude<WorkoutSessionOperation, { type: "session.create" }>>(value: Omit<T, "schemaVersion" | "ownerUserId">, ownerUserId = owner): T {
  return { schemaVersion: 1, ownerUserId, ...value } as T;
}
function setup() {
  const initial = createInitialWorkoutSessionState(snapshot);
  assert.equal(initial.ok, true);
  if (!initial.ok) throw new Error("fixture is invalid");
  return initial.value;
}
function apply(state: WorkoutSessionState, event: Parameters<typeof applyWorkoutSessionOperation>[1], target?: WorkoutSessionOperationRecord) {
  return applyWorkoutSessionOperation(state, event, target);
}

test("network snapshot validation never throws for malformed nested values", () => {
  for (const value of [null, {}, { ...snapshot, exercises: [null] }, { ...snapshot, title: 7 }, { ...snapshot, exercises: {} }]) {
    assert.equal(validateWorkoutPrescriptionSnapshot(value as WorkoutPrescriptionSnapshot).ok, false);
  }
});

test("terminal transitions prevent undo and replacement undo preserves later set dependencies", () => {
  const replaced = apply(setup(), operation({ operationId: id(70), sessionId: id(1), expectedRevision: 1,
    createdAt: time(1), type: "exercise.replace", payload: { exerciseExecutionId: id(3), exerciseId: "new", exerciseSlug: "new",
      name: { en: "New", ar: null }, repetitionUnit: "seconds", loadUnit: null, prescribedLoadKg: null } }));
  assert.equal(replaced.ok, true); if (!replaced.ok) return;
  const completed = apply(replaced.value.state, operation({ operationId: id(71), sessionId: id(1), expectedRevision: 2,
    createdAt: time(2), type: "set.complete", payload: { exerciseExecutionId: id(3), setId: id(5), performance: { unit: "seconds", durationSeconds: 30, load: null } } }));
  assert.equal(completed.ok, true); if (!completed.ok) return;
  const undo = operation({ operationId: id(72), sessionId: id(1), expectedRevision: 3, createdAt: time(3), type: "operation.undo", payload: { targetOperationId: id(70) } });
  assert.deepEqual(apply(completed.value.state, undo, replaced.value.event), { ok: false, error: { code: "operation_superseded" } });
  for (const type of ["session.complete", "session.cancel"] as const) {
    const terminal = apply(completed.value.state, operation({ operationId: id(73), sessionId: id(1), expectedRevision: 3, createdAt: time(3), type, payload: {} }));
    assert.equal(terminal.ok, true); if (!terminal.ok) return;
    assert.equal(apply(terminal.value.state, operation({ operationId: id(74), sessionId: id(1), expectedRevision: 4,
      createdAt: time(4), type: "operation.undo", payload: { targetOperationId: id(71) } }), completed.value.event).ok, false);
  }
});

test("versioned snapshot is validated, detached, and initial state has stable execution identities", () => {
  const original = structuredClone(snapshot);
  assert.equal(validateWorkoutPrescriptionSnapshot(snapshot).ok, true);
  const initial = setup();
  assert.equal(initial.sessionId, snapshot.sessionId);
  assert.equal(initial.exercises[0].sets[0].id, snapshot.exercises[0].sets[0].id);
  assert.deepEqual(snapshot, original);
  const invalid = { ...snapshot, exercises: [{ ...snapshot.exercises[0], repetitions: { min: 0, max: 12, unit: "repetitions" as const } }] };
  assert.equal(validateWorkoutPrescriptionSnapshot(invalid).ok, false);
});

test("state machine permits pause/resume and terminal completion, while rejecting invalid transitions", () => {
  const paused = apply(setup(), operation({ operationId: id(11), sessionId: id(1), expectedRevision: 1, createdAt: time(1), type: "session.pause", payload: {} }));
  assert.equal(paused.ok, true);
  if (!paused.ok) return;
  assert.equal(paused.value.state.status, "paused");
  assert.equal(apply(paused.value.state, operation({ operationId: id(12), sessionId: id(1), expectedRevision: 2, createdAt: time(2), type: "session.pause", payload: {} })).ok, false);
  const resumed = apply(paused.value.state, operation({ operationId: id(13), sessionId: id(1), expectedRevision: 2, createdAt: time(3), type: "session.resume", payload: {} }));
  assert.equal(resumed.ok, true);
  if (!resumed.ok) return;
  const completed = apply(resumed.value.state, operation({ operationId: id(14), sessionId: id(1), expectedRevision: 3, createdAt: time(4), type: "session.complete", payload: {} }));
  assert.equal(completed.ok, true);
  if (!completed.ok) return;
  assert.equal(completed.value.state.status, "completed");
  assert.equal(apply(completed.value.state, operation({ operationId: id(15), sessionId: id(1), expectedRevision: 4, createdAt: time(5), type: "session.resume", payload: {} })).ok, false);
});

test("a paused session can apply an explicit undo without reopening ordinary edits", () => {
  const paused = apply(setup(), operation({ operationId: id(16), sessionId: id(1), expectedRevision: 1, createdAt: time(1), type: "session.pause", payload: {} }));
  assert.equal(paused.ok, true);
  if (!paused.ok) return;
  const undone = apply(paused.value.state, operation({ operationId: id(17), sessionId: id(1), expectedRevision: 2, createdAt: time(2), type: "operation.undo", payload: { targetOperationId: id(16) } }), paused.value.event);
  assert.equal(undone.ok, true);
  if (!undone.ok) return;
  assert.equal(undone.value.state.status, "active");
  assert.equal(apply(paused.value.state, operation({ operationId: id(18), sessionId: id(1), expectedRevision: 2, createdAt: time(2), type: "set.complete", payload: {
    exerciseExecutionId: id(3), setId: id(5), performance: { unit: "repetitions", repetitions: 8, load: null },
  } })).ok, false);
});

test("set completion and editing preserve stable set identity and explicit measurement units", () => {
  const complete = operation({ operationId: id(20), sessionId: id(1), expectedRevision: 1, createdAt: time(1), type: "set.complete", payload: {
    exerciseExecutionId: id(3), setId: id(5), performance: { unit: "repetitions", repetitions: 9, load: { value: 37.5, unit: "kg" } },
  } });
  const result = apply(setup(), complete);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const set = result.value.state.exercises[0].sets[0];
  assert.equal(set.id, id(5));
  assert.equal(set.performance?.unit, "repetitions");
  assert.equal(apply(result.value.state, { ...complete, operationId: id(21), expectedRevision: 2 }).ok, false, "a new operation cannot complete the same set twice");
  const edit = operation({ operationId: id(22), sessionId: id(1), expectedRevision: 2, createdAt: time(2), type: "set.edit", payload: {
    exerciseExecutionId: id(3), setId: id(5), performance: { unit: "repetitions", repetitions: 10, load: { value: 40, unit: "kg" } },
  } });
  const edited = apply(result.value.state, edit);
  assert.equal(edited.ok, true);
  if (!edited.ok) return;
  assert.equal(edited.value.state.exercises[0].sets[0].id, id(5));
  const timed = operation({ operationId: id(23), sessionId: id(1), expectedRevision: 3, createdAt: time(3), type: "set.complete", payload: {
    exerciseExecutionId: id(7), setId: id(9), performance: { unit: "seconds", durationSeconds: 30, load: null },
  } });
  assert.equal(apply(edited.value.state, timed).ok, true);
  const mismatchedUnit = {
    ...timed, operationId: id(24),
    payload: { exerciseExecutionId: id(7), setId: id(9), performance: { unit: "repetitions", repetitions: 20, load: null } },
  } as unknown as typeof timed;
  assert.equal(apply(edited.value.state, mismatchedUnit).ok, false);
});

test("undo is an explicit compensating operation and cannot erase a superseded change", () => {
  const completed = apply(setup(), operation({ operationId: id(30), sessionId: id(1), expectedRevision: 1, createdAt: time(1), type: "set.complete", payload: {
    exerciseExecutionId: id(3), setId: id(5), performance: { unit: "repetitions", repetitions: 9, load: { value: 35, unit: "kg" } },
  } }));
  assert.equal(completed.ok, true);
  if (!completed.ok) return;
  const undo = operation({ operationId: id(31), sessionId: id(1), expectedRevision: 2, createdAt: time(2), type: "operation.undo", payload: { targetOperationId: id(30) } });
  const undone = apply(completed.value.state, undo, completed.value.event);
  assert.equal(undone.ok, true);
  if (!undone.ok) return;
  assert.equal(undone.value.state.exercises[0].sets[0].status, "pending");
  assert.equal(undone.value.targetEvent?.undoneBy, id(31));
  assert.equal(apply(undone.value.state, { ...undo, operationId: id(32), expectedRevision: 3 }, undone.value.targetEvent).ok, false);

  const edited = apply(completed.value.state, operation({ operationId: id(33), sessionId: id(1), expectedRevision: 2, createdAt: time(3), type: "set.edit", payload: {
    exerciseExecutionId: id(3), setId: id(5), performance: { unit: "repetitions", repetitions: 10, load: { value: 40, unit: "kg" } },
  } }));
  assert.equal(edited.ok, true);
  if (!edited.ok) return;
  const staleUndo = apply(edited.value.state, { ...undo, operationId: id(34), expectedRevision: 3 }, completed.value.event);
  assert.deepEqual(staleUndo.ok ? null : staleUndo.error.code, "operation_superseded");
});

test("reordering-independent entity changes remain undoable without overwriting newer unrelated sets", () => {
  const setA = apply(setup(), operation({ operationId: id(40), sessionId: id(1), expectedRevision: 1, createdAt: time(1), type: "set.complete", payload: {
    exerciseExecutionId: id(3), setId: id(5), performance: { unit: "repetitions", repetitions: 8, load: { value: 35, unit: "kg" } },
  } }));
  assert.equal(setA.ok, true);
  if (!setA.ok) return;
  const setB = apply(setA.value.state, operation({ operationId: id(41), sessionId: id(1), expectedRevision: 2, createdAt: time(2), type: "set.complete", payload: {
    exerciseExecutionId: id(3), setId: id(6), performance: { unit: "repetitions", repetitions: 8, load: { value: 35, unit: "kg" } },
  } }));
  assert.equal(setB.ok, true);
  if (!setB.ok) return;
  const undo = apply(setB.value.state, operation({ operationId: id(42), sessionId: id(1), expectedRevision: 3, createdAt: time(3), type: "operation.undo", payload: { targetOperationId: id(40) } }), setA.value.event);
  assert.equal(undo.ok, true);
  if (!undo.ok) return;
  assert.equal(undo.value.state.exercises[0].sets[0].status, "pending");
  assert.equal(undo.value.state.exercises[0].sets[1].status, "completed");
});

test("skip and replacement are reversible only until a later change supersedes them", () => {
  const skipped = apply(setup(), operation({ operationId: id(50), sessionId: id(1), expectedRevision: 1, createdAt: time(1), type: "exercise.skip", payload: { exerciseExecutionId: id(7), reason: "No space" } }));
  assert.equal(skipped.ok, true);
  if (!skipped.ok) return;
  const undone = apply(skipped.value.state, operation({ operationId: id(51), sessionId: id(1), expectedRevision: 2, createdAt: time(2), type: "operation.undo", payload: { targetOperationId: id(50) } }), skipped.value.event);
  assert.equal(undone.ok, true);
  if (!undone.ok) return;
  assert.equal(undone.value.state.exercises[1].status, "active");

  const replaced = apply(setup(), operation({ operationId: id(52), sessionId: id(1), expectedRevision: 1, createdAt: time(1), type: "exercise.replace", payload: {
    exerciseExecutionId: id(3), exerciseId: "push-up", exerciseSlug: "push-up", name: { en: "Push-up", ar: null },
    repetitionUnit: "repetitions", loadUnit: null, prescribedLoadKg: null,
  } }));
  assert.equal(replaced.ok, true);
  if (!replaced.ok) return;
  assert.equal(replaced.value.state.exercises[0].exerciseSlug, "push-up");
  assert.equal(snapshot.exercises[0].exerciseSlug, "barbell-bench-press", "the pinned prescription is an independent immutable value");
});
