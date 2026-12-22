export type WorkoutSessionStatus = "active" | "paused" | "completed" | "cancelled";
export type WorkoutOperationType =
  | "session.create"
  | "session.pause"
  | "session.resume"
  | "session.complete"
  | "session.cancel"
  | "set.complete"
  | "set.edit"
  | "exercise.skip"
  | "exercise.replace"
  | "operation.undo";

export type WorkoutLoadUnit = "kg" | "kg_per_hand" | "kg_assistance";
export type WorkoutLoad = Readonly<{ value: number; unit: WorkoutLoadUnit }>;

export type WorkoutPerformance =
  | Readonly<{ unit: "repetitions"; repetitions: number; durationSeconds?: never; load: WorkoutLoad | null; rpe?: number; notes?: string }>
  | Readonly<{ unit: "seconds"; durationSeconds: number; repetitions?: never; load: WorkoutLoad | null; rpe?: number; notes?: string }>;

export interface WorkoutPrescriptionExercise {
  readonly executionId: string;
  readonly exerciseId: string;
  readonly exerciseSlug: string | null;
  readonly name: Readonly<{ en: string; ar: string | null }>;
  readonly targetMuscles: readonly string[];
  readonly repetitionUnit: "repetitions" | "seconds";
  readonly loadUnit: WorkoutLoadUnit | null;
  readonly prescribedLoadKg: number | null;
  readonly sets: readonly Readonly<{ id: string; number: number }>[];
  readonly repetitions: Readonly<{ min: number; max: number; unit: "repetitions" | "seconds" }>;
  readonly restSeconds: number;
  readonly notes: string | null;
}

/** Pinned prescription. Runtime code never updates this object after session creation. */
export interface WorkoutPrescriptionSnapshot {
  readonly schemaVersion: 1;
  readonly sessionId: string;
  readonly sourcePlanId: string | null;
  readonly sourcePlanUpdatedAt: string | null;
  readonly title: string;
  readonly dayNumber: number;
  readonly createdAt: string;
  readonly exercises: readonly WorkoutPrescriptionExercise[];
}

export interface WorkoutSetState {
  readonly id: string;
  readonly number: number;
  readonly status: "pending" | "completed";
  readonly performance: WorkoutPerformance | null;
  readonly completedAt: string | null;
  readonly lastOperationId: string | null;
}

export interface WorkoutExerciseState {
  readonly executionId: string;
  readonly exerciseId: string;
  readonly exerciseSlug: string | null;
  readonly name: Readonly<{ en: string; ar: string | null }>;
  readonly repetitionUnit: "repetitions" | "seconds";
  readonly loadUnit: WorkoutLoadUnit | null;
  readonly prescribedLoadKg: number | null;
  readonly status: "active" | "skipped";
  readonly skipReason: string | null;
  readonly lastOperationId: string | null;
  readonly sets: readonly WorkoutSetState[];
}

export interface WorkoutSessionState {
  readonly schemaVersion: 1;
  readonly sessionId: string;
  readonly revision: number;
  readonly status: WorkoutSessionStatus;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly pausedAt: string | null;
  readonly completedAt: string | null;
  readonly cancelledAt: string | null;
  readonly exercises: readonly WorkoutExerciseState[];
  /** Last operation per independently reversible entity. */
  readonly lastOperationByKey: Readonly<Record<string, string>>;
}

export interface WorkoutSessionRecord {
  readonly id: string;
  readonly ownerUserId: string;
  readonly snapshot: WorkoutPrescriptionSnapshot;
  readonly state: WorkoutSessionState;
  readonly remoteRevision: number | null;
  readonly syncState: "local_only" | "pending" | "synced" | "conflict";
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly conflict?: Readonly<{
    operationId: string;
    currentRevision: number;
    remoteState: WorkoutSessionState;
  }>;
}

export interface CreateWorkoutSessionOperation {
  readonly schemaVersion: 1;
  readonly operationId: string;
  readonly sessionId: string;
  readonly ownerUserId: string;
  readonly expectedRevision: null;
  readonly createdAt: string;
  readonly type: "session.create";
  readonly payload: Readonly<{ snapshot: WorkoutPrescriptionSnapshot }>;
}

export type WorkoutSessionOperation =
  | CreateWorkoutSessionOperation
  | Readonly<{
      schemaVersion: 1;
      operationId: string;
      sessionId: string;
      ownerUserId: string;
      expectedRevision: number;
      createdAt: string;
      type: "session.pause" | "session.resume" | "session.complete" | "session.cancel";
      payload: Readonly<Record<string, never>>;
    }>
  | Readonly<{
      schemaVersion: 1;
      operationId: string;
      sessionId: string;
      ownerUserId: string;
      expectedRevision: number;
      createdAt: string;
      type: "set.complete" | "set.edit";
      payload: Readonly<{ exerciseExecutionId: string; setId: string; performance: WorkoutPerformance }>;
    }>
  | Readonly<{
      schemaVersion: 1;
      operationId: string;
      sessionId: string;
      ownerUserId: string;
      expectedRevision: number;
      createdAt: string;
      type: "exercise.skip";
      payload: Readonly<{ exerciseExecutionId: string; reason: string | null }>;
    }>
  | Readonly<{
      schemaVersion: 1;
      operationId: string;
      sessionId: string;
      ownerUserId: string;
      expectedRevision: number;
      createdAt: string;
      type: "exercise.replace";
      payload: Readonly<{
        exerciseExecutionId: string;
        exerciseId: string;
        exerciseSlug: string;
        name: Readonly<{ en: string; ar: string | null }>;
        repetitionUnit: "repetitions" | "seconds";
        loadUnit: WorkoutLoadUnit | null;
        prescribedLoadKg: number | null;
      }>;
    }>
  | Readonly<{
      schemaVersion: 1;
      operationId: string;
      sessionId: string;
      ownerUserId: string;
      expectedRevision: number;
      createdAt: string;
      type: "operation.undo";
      payload: Readonly<{ targetOperationId: string }>;
    }>;

export type WorkoutUndoInverse =
  | Readonly<{ kind: "session_status"; status: "active" | "paused"; pausedAt: string | null }>
  | Readonly<{ kind: "set"; exerciseExecutionId: string; setId: string; status: "pending" | "completed"; performance: WorkoutPerformance | null; completedAt: string | null }>
  | Readonly<{ kind: "exercise_status"; exerciseExecutionId: string; status: "active" | "skipped"; skipReason: string | null }>
  | Readonly<{ kind: "exercise_replacement"; exerciseExecutionId: string; exerciseId: string; exerciseSlug: string | null; name: Readonly<{ en: string; ar: string | null }>; repetitionUnit: "repetitions" | "seconds"; loadUnit: WorkoutLoadUnit | null; prescribedLoadKg: number | null }>;

export interface WorkoutSessionOperationRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly ownerUserId: string;
  readonly operation: WorkoutSessionOperation;
  readonly effectKey: string | null;
  readonly inverse: WorkoutUndoInverse | null;
  readonly status: "pending" | "synced" | "conflict" | "permanent_failure";
  readonly undoneBy: string | null;
}

export type WorkoutSessionErrorCode =
  | "invalid_snapshot"
  | "identity_mismatch"
  | "revision_conflict"
  | "invalid_transition"
  | "session_not_active"
  | "exercise_not_found"
  | "set_not_found"
  | "set_already_completed"
  | "set_not_completed"
  | "exercise_already_skipped"
  | "exercise_has_logged_sets"
  | "invalid_performance"
  | "operation_not_undoable"
  | "operation_already_undone"
  | "operation_superseded";

export type WorkoutSessionResult<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; error: Readonly<{ code: WorkoutSessionErrorCode; details?: Readonly<Record<string, string | number | null>> }> }>;
