import {
  applyWorkoutSessionOperation,
  createInitialWorkoutSessionState,
  validateWorkoutPrescriptionSnapshot,
  type WorkoutLoadUnit,
  type WorkoutPerformance,
  type WorkoutPrescriptionSnapshot,
  type WorkoutSessionOperation,
  type WorkoutSessionOperationRecord,
  type WorkoutSessionState,
} from "@/domains/workout-session";
import type { WorkoutPlanRecord } from "@/lib/offline/db";
import { db, type StoredWorkoutSessionOperationRecord, type StoredWorkoutSessionRecord } from "@/lib/offline/db";
import { getOfflineOwner, scheduleSyncAttempt } from "@/lib/offline/sync";
import { catalogExercise } from "@/lib/app/plan-generation";

export interface WorkoutSessionPlanExercise {
  exercise_id: string;
  exercise_slug?: string;
  name_en?: string;
  name_ar?: string;
  primary_muscle?: string;
  target_muscles?: string[];
  sets: number;
  reps_min: number;
  reps_max: number;
  rest_seconds: number;
  starting_weight_kg?: number;
  load_unit?: string;
  rep_unit?: "repetitions" | "seconds";
  notes?: string;
}

function loadUnit(value: string | undefined): WorkoutLoadUnit | null {
  if (value === "per_hand_kg") return "kg_per_hand";
  if (value === "assistance_kg") return "kg_assistance";
  if (value === "added_kg" || value === "total_external_kg" || value === "kg") return "kg";
  return null;
}

export function snapshotFromPlan(plan: WorkoutPlanRecord, dayNumber: number, sessionId: string, createdAt = new Date().toISOString()): WorkoutPrescriptionSnapshot {
  const days = plan.plan.days;
  if (!Array.isArray(days)) throw new Error("The saved plan has no training days.");
  const day = days.find((value): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)
    && (value as Record<string, unknown>).day === dayNumber);
  if (!day || typeof day.name !== "string" || !Array.isArray(day.exercises) || day.exercises.length < 1 || day.exercises.length > 12) {
    throw new Error("The selected training day is unavailable.");
  }
  const exercises = day.exercises.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("The saved exercise is invalid.");
    const exercise = raw as unknown as WorkoutSessionPlanExercise;
    const metadata = catalogExercise({ slug: exercise.exercise_slug ?? exercise.exercise_id, name_en: exercise.name_en ?? "" });
    const slug = exercise.exercise_slug ?? metadata?.slug ?? null;
    const id = exercise.exercise_id || slug;
    const repetitionUnit = exercise.rep_unit ?? metadata?.rep_unit ?? "repetitions";
    if (!id || !Number.isInteger(exercise.sets) || exercise.sets < 1 || exercise.sets > 20
      || !Number.isInteger(exercise.reps_min) || !Number.isInteger(exercise.reps_max) || exercise.reps_min < 1 || exercise.reps_max < exercise.reps_min
      || !Number.isInteger(exercise.rest_seconds) || exercise.rest_seconds < 0) throw new Error("The saved exercise prescription is invalid.");
    const setSlots = Array.from({ length: exercise.sets }, (_, setIndex) => ({ id: crypto.randomUUID(), number: setIndex + 1 }));
    return {
      executionId: crypto.randomUUID(),
      exerciseId: id,
      exerciseSlug: slug,
      name: { en: exercise.name_en ?? metadata?.name_en ?? id, ar: exercise.name_ar ?? metadata?.name_ar ?? null },
      targetMuscles: Array.isArray(exercise.target_muscles)
        ? exercise.target_muscles.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
        : metadata
          ? [metadata.primary_muscle, ...metadata.secondary_muscles]
          : exercise.primary_muscle ? [exercise.primary_muscle] : [],
      repetitionUnit,
      loadUnit: loadUnit(exercise.load_unit ?? metadata?.load_unit),
      prescribedLoadKg: Number.isFinite(exercise.starting_weight_kg) ? exercise.starting_weight_kg! : null,
      sets: setSlots,
      repetitions: { min: exercise.reps_min, max: exercise.reps_max, unit: repetitionUnit },
      restSeconds: exercise.rest_seconds,
      notes: exercise.notes ?? null,
    };
  });
  const snapshot: WorkoutPrescriptionSnapshot = {
    schemaVersion: 1,
    sessionId,
    sourcePlanId: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(plan.id) ? plan.id : null,
    sourcePlanUpdatedAt: Number.isFinite(Date.parse(plan.updated_at)) ? new Date(plan.updated_at).toISOString() : null,
    title: `${plan.title} · ${day.name}`.slice(0, 200),
    dayNumber,
    createdAt,
    exercises,
  };
  const checked = validateWorkoutPrescriptionSnapshot(snapshot);
  if (!checked.ok) throw new Error(`The selected prescription is invalid (${checked.error.code}).`);
  return checked.value;
}

function storedSession(ownerUserId: string, snapshot: WorkoutPrescriptionSnapshot, state: WorkoutSessionState, createdAt: string): StoredWorkoutSessionRecord {
  return {
    id: snapshot.sessionId,
    owner_user_id: ownerUserId,
    source_plan_id: snapshot.sourcePlanId,
    status: state.status,
    started_at: state.startedAt,
    snapshot,
    state,
    remote_revision: null,
    sync_state: ownerUserId ? "pending" : "local_only",
    created_at: createdAt,
    updated_at: state.updatedAt,
  };
}

function queued(operation: WorkoutSessionOperation, state: WorkoutSessionState, ownerUserId: string, createdAt: string) {
  return {
    kind: "workout_session_operation" as const,
    table: "workout_sessions" as const,
    operation: "command" as const,
    record_id: operation.sessionId,
    owner_user_id: ownerUserId,
    // The server stores this deterministic materialized result after validating
    // the revision. Keeping it in the command makes replay independent of the
    // browser runtime while the operation itself remains the audit record.
    payload: { ...operation, materializedState: state } as unknown as Record<string, unknown>,
    client_mutation_id: operation.operationId,
    created_at: createdAt,
    attempts: 0,
    status: "pending" as const,
  };
}

function operationRecord(event: WorkoutSessionOperationRecord): StoredWorkoutSessionOperationRecord {
  return {
    ...event,
    operation_type: event.operation.type,
    created_at: event.operation.createdAt,
    sync_state: event.status,
  };
}

export async function startWorkoutSession(plan: WorkoutPlanRecord, dayNumber: number, ownerUserId: string, sessionId = crypto.randomUUID()): Promise<StoredWorkoutSessionRecord> {
  if (!ownerUserId || getOfflineOwner() !== ownerUserId) throw new Error("The signed-in account changed.");
  const createdAt = new Date().toISOString();
  const snapshot = snapshotFromPlan(plan, dayNumber, sessionId, createdAt);
  const initial = createInitialWorkoutSessionState(snapshot);
  if (!initial.ok) throw new Error(`The workout session could not be created (${initial.error.code}).`);
  const operation: WorkoutSessionOperation = {
    schemaVersion: 1, operationId: sessionId, sessionId, ownerUserId, expectedRevision: null,
    createdAt, type: "session.create", payload: { snapshot },
  };
  const created = storedSession(ownerUserId, snapshot, initial.value, createdAt);
  const event = operationRecord({ id: operation.operationId, sessionId, ownerUserId, operation, effectKey: null, inverse: null, status: "pending", undoneBy: null });
  const result = await db.transaction("rw", db.workout_sessions, db.workout_session_operations, db.sync_queue, async () => {
    const existing = await db.workout_sessions.get(sessionId);
    if (existing) {
      if (existing.owner_user_id !== ownerUserId) throw new Error("Workout session belongs to another account.");
      return existing;
    }
    await db.workout_sessions.add(created);
    await db.workout_session_operations.add(event);
    await db.sync_queue.add(queued(operation, created.state, ownerUserId, createdAt));
    return created;
  });
  scheduleSyncAttempt();
  return result;
}

type Mutation = Exclude<WorkoutSessionOperation, { type: "session.create" }>;
type MutationType = Mutation["type"];
type PayloadFor<T extends MutationType> =
  T extends "session.pause" | "session.resume" | "session.complete" | "session.cancel"
    ? Readonly<Record<string, never>>
    : T extends "set.complete" | "set.edit"
      ? Readonly<{ exerciseExecutionId: string; setId: string; performance: WorkoutPerformance }>
      : T extends "exercise.skip"
        ? Readonly<{ exerciseExecutionId: string; reason: string | null }>
        : T extends "exercise.replace"
          ? Extract<Mutation, { type: "exercise.replace" }>["payload"]
          : T extends "operation.undo"
            ? Readonly<{ targetOperationId: string }>
            : never;

async function commitOperation<T extends MutationType>(sessionId: string, type: T, payload: PayloadFor<T>, targetOperationId?: string): Promise<StoredWorkoutSessionRecord> {
  const ownerUserId = getOfflineOwner();
  if (!ownerUserId) throw new Error("Sign in to save workout sessions across devices.");
  const operationId = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const updated = await db.transaction("rw", db.workout_sessions, db.workout_session_operations, db.sync_queue, async () => {
    const current = await db.workout_sessions.get(sessionId);
    if (!current || current.owner_user_id !== ownerUserId) throw new Error("Workout session is unavailable for this account.");
    if (current.sync_state === "conflict") throw new Error("Resolve the saved workout conflict before making more changes.");
    const target = type === "operation.undo" && targetOperationId ? await db.workout_session_operations.get(targetOperationId) : undefined;
    if (type === "operation.undo" && (!target || target.ownerUserId !== ownerUserId || target.sessionId !== sessionId)) {
      throw new Error("The operation to undo is unavailable.");
    }
    const operation = {
      schemaVersion: 1 as const, operationId, sessionId, ownerUserId, expectedRevision: current.state.revision,
      createdAt, type, payload,
    } as Mutation;
    const applied = applyWorkoutSessionOperation(current.state, operation, target);
    if (!applied.ok) throw new Error(`Workout change rejected (${applied.error.code}).`);
    const next: StoredWorkoutSessionRecord = {
      ...current,
      state: applied.value.state,
      status: applied.value.state.status,
      updated_at: applied.value.state.updatedAt,
      sync_state: "pending",
      conflict: undefined,
    };
    await db.workout_sessions.put(next);
    await db.workout_session_operations.add(operationRecord(applied.value.event));
    if (applied.value.targetEvent) {
      const existingTarget = await db.workout_session_operations.get(applied.value.targetEvent.id);
      if (!existingTarget) throw new Error("Undo target disappeared during update.");
      await db.workout_session_operations.put({ ...existingTarget, undoneBy: operationId });
    }
    await db.sync_queue.add(queued(operation, next.state, ownerUserId, createdAt));
    return next;
  });
  scheduleSyncAttempt();
  return updated;
}

export function transitionWorkoutSession(sessionId: string, type: "session.pause" | "session.resume" | "session.complete" | "session.cancel") {
  return commitOperation(sessionId, type, {});
}

export function completeWorkoutSet(sessionId: string, exerciseExecutionId: string, setId: string, performance: WorkoutPerformance) {
  return commitOperation(sessionId, "set.complete", { exerciseExecutionId, setId, performance });
}

export function editWorkoutSet(sessionId: string, exerciseExecutionId: string, setId: string, performance: WorkoutPerformance) {
  return commitOperation(sessionId, "set.edit", { exerciseExecutionId, setId, performance });
}

export function skipWorkoutExercise(sessionId: string, exerciseExecutionId: string, reason: string | null = null) {
  return commitOperation(sessionId, "exercise.skip", { exerciseExecutionId, reason });
}

export function replaceWorkoutExercise(sessionId: string, payload: PayloadFor<"exercise.replace">) {
  return commitOperation(sessionId, "exercise.replace", payload);
}

export function undoWorkoutSessionOperation(sessionId: string, targetOperationId: string) {
  return commitOperation(sessionId, "operation.undo", { targetOperationId }, targetOperationId);
}

export async function getWorkoutSession(sessionId: string, ownerUserId: string): Promise<StoredWorkoutSessionRecord | undefined> {
  const record = await db.workout_sessions.get(sessionId);
  return record?.owner_user_id === ownerUserId ? record : undefined;
}

/** Recovers an unfinished local session when browser storage for the session
 * pointer is unavailable (for example after a private-window reload). */
export async function findActiveWorkoutSession(ownerUserId: string, sourcePlanId: string | null, dayNumber: number): Promise<StoredWorkoutSessionRecord | undefined> {
  const rows = await db.workout_sessions.where("owner_user_id").equals(ownerUserId).toArray();
  return rows
    .filter((row) => row.source_plan_id === sourcePlanId && row.snapshot.dayNumber === dayNumber
      && (row.state.status === "active" || row.state.status === "paused"))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
}

export async function importRemoteWorkoutSession(value: StoredWorkoutSessionRecord): Promise<boolean> {
  const ownerUserId = getOfflineOwner();
  if (!ownerUserId || value.owner_user_id !== ownerUserId || value.id !== value.state.sessionId || value.id !== value.snapshot.sessionId) return false;
  const checked = validateWorkoutPrescriptionSnapshot(value.snapshot);
  if (!checked.ok) return false;
  return db.transaction("rw", db.workout_sessions, db.sync_queue, async () => {
    const existing = await db.workout_sessions.get(value.id);
    if (existing && existing.owner_user_id !== ownerUserId) return false;
    const pending = await db.sync_queue.where("record_id").equals(value.id).filter(item => item.owner_user_id === ownerUserId
      && item.kind === "workout_session_operation" && (item.status === "pending" || item.status === "in_flight" || item.status === "retry_wait")).count();
    if (pending > 0) return false;
    if (existing && existing.state.revision > value.state.revision) return false;
    await db.workout_sessions.put({ ...value, sync_state: "synced", remote_revision: value.state.revision });
    return true;
  });
}

export type { WorkoutSessionState };
