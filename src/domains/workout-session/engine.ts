import type {
  CreateWorkoutSessionOperation,
  WorkoutExerciseState,
  WorkoutOperationType,
  WorkoutPrescriptionSnapshot,
  WorkoutSessionOperation,
  WorkoutSessionOperationRecord,
  WorkoutSessionResult,
  WorkoutSessionState,
  WorkoutUndoInverse,
  WorkoutPerformance,
  WorkoutSessionStatus,
  WorkoutLoadUnit,
} from "./contracts";
import { workoutPrescriptionSnapshotSchema, workoutSessionOperationSchema } from "./validation";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const instant = (value: string) => Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString() === value;
const failure = <T>(code: Parameters<typeof errorResult>[0], details?: Record<string, string | number | null>): WorkoutSessionResult<T> => ({
  ok: false,
  error: { code, ...(details ? { details } : {}) },
});
function errorResult(code: import("./contracts").WorkoutSessionErrorCode) { return code; }

const loadUnits = new Set<WorkoutLoadUnit>(["kg", "kg_per_hand", "kg_assistance"]);
const statuses = new Set<WorkoutSessionStatus>(["active", "paused", "completed", "cancelled"]);

export function validateWorkoutPrescriptionSnapshot(snapshot: WorkoutPrescriptionSnapshot): WorkoutSessionResult<WorkoutPrescriptionSnapshot> {
  if (!workoutPrescriptionSnapshotSchema.safeParse(snapshot).success) return failure("invalid_snapshot");
  if (snapshot.schemaVersion !== 1 || !uuid.test(snapshot.sessionId) || !instant(snapshot.createdAt)
    || !snapshot.title.trim() || snapshot.title.length > 200 || !Number.isInteger(snapshot.dayNumber)
    || snapshot.dayNumber < 1 || snapshot.dayNumber > 7 || snapshot.exercises.length < 1 || snapshot.exercises.length > 12) {
    return failure("invalid_snapshot");
  }
  if (snapshot.sourcePlanId !== null && !uuid.test(snapshot.sourcePlanId)) return failure("invalid_snapshot");
  if (snapshot.sourcePlanUpdatedAt !== null && !instant(snapshot.sourcePlanUpdatedAt)) return failure("invalid_snapshot");
  const exerciseIds = new Set<string>();
  const setIds = new Set<string>();
  for (const exercise of snapshot.exercises) {
    if (!uuid.test(exercise.executionId) || exerciseIds.has(exercise.executionId)
      || !exercise.exerciseId.trim() || exercise.exerciseId.length > 200
      || (exercise.exerciseSlug !== null && (!exercise.exerciseSlug.trim() || exercise.exerciseSlug.length > 200))
      || !exercise.name.en.trim() || exercise.name.en.length > 200
      || (exercise.name.ar !== null && exercise.name.ar.length > 200)
      || !["repetitions", "seconds"].includes(exercise.repetitionUnit)
      || exercise.repetitions.unit !== exercise.repetitionUnit
      || !Number.isInteger(exercise.repetitions.min) || !Number.isInteger(exercise.repetitions.max)
      || exercise.repetitions.min < 1 || exercise.repetitions.max < exercise.repetitions.min || exercise.repetitions.max > 10_000
      || !Number.isInteger(exercise.restSeconds) || exercise.restSeconds < 0 || exercise.restSeconds > 3_600
      || !Number.isInteger(exercise.sets.length) || exercise.sets.length < 1 || exercise.sets.length > 20) {
      return failure("invalid_snapshot", { field: "exercise" });
    }
    if (exercise.loadUnit !== null && !loadUnits.has(exercise.loadUnit)) return failure("invalid_snapshot", { field: "loadUnit" });
    if (exercise.prescribedLoadKg !== null && (!Number.isFinite(exercise.prescribedLoadKg) || exercise.prescribedLoadKg < 0 || exercise.prescribedLoadKg > 1_000)) {
      return failure("invalid_snapshot", { field: "prescribedLoadKg" });
    }
    const numbers = new Set<number>();
    for (const set of exercise.sets) {
      if (!uuid.test(set.id) || setIds.has(set.id) || !Number.isInteger(set.number) || set.number < 1 || numbers.has(set.number)) {
        return failure("invalid_snapshot", { field: "sets" });
      }
      setIds.add(set.id);
      numbers.add(set.number);
    }
    exerciseIds.add(exercise.executionId);
  }
  return { ok: true, value: snapshot };
}

export function createInitialWorkoutSessionState(snapshot: WorkoutPrescriptionSnapshot): WorkoutSessionResult<WorkoutSessionState> {
  const checked = validateWorkoutPrescriptionSnapshot(snapshot);
  if (!checked.ok) return checked;
  return {
    ok: true,
    value: {
      schemaVersion: 1,
      sessionId: snapshot.sessionId,
      revision: 1,
      status: "active",
      startedAt: snapshot.createdAt,
      updatedAt: snapshot.createdAt,
      pausedAt: null,
      completedAt: null,
      cancelledAt: null,
      exercises: snapshot.exercises.map(exercise => ({
        executionId: exercise.executionId,
        exerciseId: exercise.exerciseId,
        exerciseSlug: exercise.exerciseSlug,
        name: exercise.name,
        repetitionUnit: exercise.repetitionUnit,
        loadUnit: exercise.loadUnit,
        prescribedLoadKg: exercise.prescribedLoadKg,
        status: "active",
        skipReason: null,
        lastOperationId: null,
        sets: exercise.sets.map(set => ({ id: set.id, number: set.number, status: "pending", performance: null, completedAt: null, lastOperationId: null })),
      })),
      lastOperationByKey: {},
    },
  };
}

function validPerformance(value: WorkoutPerformance, expectedUnit: WorkoutExerciseState["repetitionUnit"]): boolean {
  if (!value || value.unit !== expectedUnit) return false;
  const measured = value.unit === "repetitions" ? value.repetitions : value.durationSeconds;
  if (!Number.isInteger(measured) || measured < 1 || measured > 10_000) return false;
  if (value.load !== null && (!loadUnits.has(value.load.unit) || !Number.isFinite(value.load.value) || value.load.value < 0 || value.load.value > 1_000)) return false;
  if (value.rpe !== undefined && (!Number.isFinite(value.rpe) || value.rpe < 1 || value.rpe > 10)) return false;
  return value.notes === undefined || (typeof value.notes === "string" && value.notes.length <= 2_000);
}

function withOperation(state: WorkoutSessionState, operation: WorkoutSessionOperation, fields: Partial<WorkoutSessionState>, effectKey: string): WorkoutSessionState {
  return {
    ...state,
    ...fields,
    revision: state.revision + 1,
    updatedAt: operation.createdAt,
    lastOperationByKey: { ...state.lastOperationByKey, [effectKey]: operation.operationId },
  };
}

function findExercise(state: WorkoutSessionState, id: string): WorkoutExerciseState | undefined {
  return state.exercises.find(exercise => exercise.executionId === id);
}

function resultWith<T>(value: T): WorkoutSessionResult<T> { return { ok: true, value }; }

export interface AppliedWorkoutOperation {
  readonly state: WorkoutSessionState;
  readonly event: WorkoutSessionOperationRecord;
  readonly targetEvent?: WorkoutSessionOperationRecord;
}

/** Pure state transition. Persistence and duplicate operation lookup belong to the application layer. */
export function applyWorkoutSessionOperation(
  state: WorkoutSessionState,
  operation: Exclude<WorkoutSessionOperation, CreateWorkoutSessionOperation>,
  targetEvent?: WorkoutSessionOperationRecord,
): WorkoutSessionResult<AppliedWorkoutOperation> {
  if (!workoutSessionOperationSchema.safeParse(operation).success) return failure("identity_mismatch");
  if (operation.schemaVersion !== 1 || !uuid.test(operation.operationId) || !uuid.test(operation.sessionId)
    || !uuid.test(operation.ownerUserId) || !instant(operation.createdAt) || operation.sessionId !== state.sessionId) {
    return failure("identity_mismatch");
  }
  if (!Number.isSafeInteger(operation.expectedRevision) || operation.expectedRevision !== state.revision) {
    return failure("revision_conflict", { expected: operation.expectedRevision, current: state.revision });
  }
  if (state.revision >= Number.MAX_SAFE_INTEGER) return failure("revision_conflict");
  if (state.status === "completed" || state.status === "cancelled") return failure("invalid_transition");
  const makeEvent = (next: WorkoutSessionState, effectKey: string | null, inverse: WorkoutUndoInverse | null, target?: WorkoutSessionOperationRecord): WorkoutSessionResult<AppliedWorkoutOperation> => resultWith<AppliedWorkoutOperation>({
    state: next,
    event: { id: operation.operationId, sessionId: state.sessionId, ownerUserId: operation.ownerUserId, operation, effectKey, inverse, status: "pending" as const, undoneBy: null },
    ...(target ? { targetEvent: target } : {}),
  });

  if (operation.type.startsWith("session.")) {
    const transition = operation.type.slice("session.".length);
    let nextStatus: WorkoutSessionStatus;
    let inverse: WorkoutUndoInverse | null = null;
    if (transition === "pause" && state.status === "active") {
      nextStatus = "paused";
      inverse = { kind: "session_status", status: state.status, pausedAt: state.pausedAt };
    } else if (transition === "resume" && state.status === "paused") {
      nextStatus = "active";
      inverse = { kind: "session_status", status: state.status, pausedAt: state.pausedAt };
    } else if (transition === "complete" && (state.status === "active" || state.status === "paused")) nextStatus = "completed";
    else if (transition === "cancel" && (state.status === "active" || state.status === "paused")) nextStatus = "cancelled";
    else return failure("invalid_transition", { from: state.status, operation: operation.type });
    const effectKey = "session.status";
    const next = withOperation(state, operation, {
      status: nextStatus,
      pausedAt: nextStatus === "paused" ? operation.createdAt : null,
      completedAt: nextStatus === "completed" ? operation.createdAt : null,
      cancelledAt: nextStatus === "cancelled" ? operation.createdAt : null,
    }, effectKey);
    return makeEvent(next, effectKey, inverse);
  }

  // A paused session cannot accept new performance changes, but a compensating
  // operation may still be needed to undo the last durable change while it is
  // paused. Terminal sessions remain immutable because undo is only allowed
  // for operations with an explicit inverse and an unchanged effect key.
  if (state.status !== "active" && operation.type !== "operation.undo") {
    return failure("session_not_active", { status: state.status });
  }

  if (operation.type === "set.complete" || operation.type === "set.edit") {
    const exercise = findExercise(state, operation.payload.exerciseExecutionId);
    if (!exercise) return failure("exercise_not_found");
    if (exercise.status === "skipped") return failure("session_not_active", { status: "exercise_skipped" });
    const set = exercise.sets.find(item => item.id === operation.payload.setId);
    if (!set) return failure("set_not_found");
    if (!validPerformance(operation.payload.performance, exercise.repetitionUnit)) return failure("invalid_performance");
    if (operation.payload.performance.load !== null && operation.payload.performance.load.unit !== exercise.loadUnit) return failure("invalid_performance");
    if (operation.type === "set.complete" && set.status !== "pending") return failure("set_already_completed");
    if (operation.type === "set.edit" && set.status !== "completed") return failure("set_not_completed");
    const effectKey = `set:${set.id}`;
    const inverse: WorkoutUndoInverse = { kind: "set", exerciseExecutionId: exercise.executionId, setId: set.id, status: set.status, performance: set.performance, completedAt: set.completedAt };
    const exercises = state.exercises.map(item => item.executionId !== exercise.executionId ? item : {
      ...item,
      sets: item.sets.map(current => current.id !== set.id ? current : {
        ...current, status: "completed" as const, performance: operation.payload.performance,
        completedAt: set.completedAt ?? operation.createdAt, lastOperationId: operation.operationId,
      }),
    });
    return makeEvent(withOperation(state, operation, { exercises }, effectKey), effectKey, inverse);
  }

  if (operation.type === "exercise.skip") {
    const exercise = findExercise(state, operation.payload.exerciseExecutionId);
    if (!exercise) return failure("exercise_not_found");
    if (exercise.status === "skipped") return failure("exercise_already_skipped");
    if (exercise.sets.some(set => set.status === "completed")) return failure("exercise_has_logged_sets");
    const effectKey = `exercise:${exercise.executionId}`;
    const inverse: WorkoutUndoInverse = { kind: "exercise_status", exerciseExecutionId: exercise.executionId, status: exercise.status, skipReason: exercise.skipReason };
    const exercises = state.exercises.map(item => item.executionId === exercise.executionId
      ? { ...item, status: "skipped" as const, skipReason: operation.payload.reason, lastOperationId: operation.operationId }
      : item);
    return makeEvent(withOperation(state, operation, { exercises }, effectKey), effectKey, inverse);
  }

  if (operation.type === "exercise.replace") {
    const exercise = findExercise(state, operation.payload.exerciseExecutionId);
    if (!exercise) return failure("exercise_not_found");
    if (exercise.sets.some(set => set.status === "completed")) return failure("exercise_has_logged_sets");
    const effectKey = `exercise:${exercise.executionId}`;
    const inverse: WorkoutUndoInverse = {
      kind: "exercise_replacement", exerciseExecutionId: exercise.executionId,
      exerciseId: exercise.exerciseId, exerciseSlug: exercise.exerciseSlug, name: exercise.name,
      repetitionUnit: exercise.repetitionUnit, loadUnit: exercise.loadUnit, prescribedLoadKg: exercise.prescribedLoadKg,
    };
    const exercises = state.exercises.map(item => item.executionId === exercise.executionId ? {
      ...item,
      exerciseId: operation.payload.exerciseId,
      exerciseSlug: operation.payload.exerciseSlug,
      name: operation.payload.name,
      repetitionUnit: operation.payload.repetitionUnit,
      loadUnit: operation.payload.loadUnit,
      prescribedLoadKg: operation.payload.prescribedLoadKg,
      lastOperationId: operation.operationId,
    } : item);
    return makeEvent(withOperation(state, operation, { exercises }, effectKey), effectKey, inverse);
  }

  if (operation.type === "operation.undo") {
    if (!targetEvent || targetEvent.sessionId !== state.sessionId || targetEvent.ownerUserId !== operation.ownerUserId
      || targetEvent.operation.operationId !== operation.payload.targetOperationId
      || (targetEvent.status !== "pending" && targetEvent.status !== "synced")) return failure("operation_not_undoable");
    if (targetEvent.undoneBy) return failure("operation_already_undone");
    if (!targetEvent.inverse || !targetEvent.effectKey || targetEvent.operation.type === "operation.undo" || targetEvent.operation.type === "session.complete"
      || targetEvent.operation.type === "session.cancel" || targetEvent.operation.type === "session.create") return failure("operation_not_undoable");
    if (state.lastOperationByKey[targetEvent.effectKey] !== targetEvent.operation.operationId) return failure("operation_superseded");
    const inverse = targetEvent.inverse;
    // Exercise replacement affects the interpretation of every set, including
    // work completed and subsequently undone. Never erase that dependency.
    if (inverse.kind === "exercise_replacement") {
      const exercise = findExercise(state, inverse.exerciseExecutionId);
      if (!exercise || exercise.sets.some(set => set.lastOperationId !== null)) return failure("operation_superseded");
    }
    let next: WorkoutSessionState;
    if (inverse.kind === "session_status") {
      next = withOperation(state, operation, { status: inverse.status, pausedAt: inverse.pausedAt }, targetEvent.effectKey);
    } else if (inverse.kind === "set") {
      const exercises = state.exercises.map(exercise => exercise.executionId !== inverse.exerciseExecutionId ? exercise : {
        ...exercise,
        sets: exercise.sets.map(set => set.id !== inverse.setId ? set : {
          ...set, status: inverse.status, performance: inverse.performance, completedAt: inverse.completedAt,
          lastOperationId: operation.operationId,
        }),
      });
      next = withOperation(state, operation, { exercises }, targetEvent.effectKey);
    } else if (inverse.kind === "exercise_status") {
      const exercises = state.exercises.map(exercise => exercise.executionId === inverse.exerciseExecutionId
        ? { ...exercise, status: inverse.status, skipReason: inverse.skipReason, lastOperationId: operation.operationId }
        : exercise);
      next = withOperation(state, operation, { exercises }, targetEvent.effectKey);
    } else {
      const exercises = state.exercises.map(exercise => exercise.executionId === inverse.exerciseExecutionId ? {
        ...exercise,
        exerciseId: inverse.exerciseId, exerciseSlug: inverse.exerciseSlug, name: inverse.name,
        repetitionUnit: inverse.repetitionUnit, loadUnit: inverse.loadUnit, prescribedLoadKg: inverse.prescribedLoadKg,
        lastOperationId: operation.operationId,
      } : exercise);
      next = withOperation(state, operation, { exercises }, targetEvent.effectKey);
    }
    return makeEvent(next, targetEvent.effectKey, null, { ...targetEvent, undoneBy: operation.operationId });
  }

  return failure("invalid_transition", { operation: operation.type as WorkoutOperationType });
}

export function isWorkoutSessionStatus(value: unknown): value is WorkoutSessionStatus {
  return typeof value === "string" && statuses.has(value as WorkoutSessionStatus);
}
