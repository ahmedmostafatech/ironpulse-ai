import {
  applyWorkoutSessionOperation, createInitialWorkoutSessionState, equalWorkoutJson,
  workoutOperationAcceptedResultSchema, workoutPrescriptionSnapshotSchema,
  workoutSessionOperationRecordSchema, workoutSessionOperationSchema, workoutSessionStateSchema,
  workoutStateMatchesSnapshot,
  type WorkoutSessionOperation, type WorkoutSessionOperationRecord, type WorkoutSessionState,
} from "../../domains/workout-session";
import type { WorkoutCommandRepository } from "../../infrastructure/supabase/workout-command-repository";

const failed = (code: string) => ({ ok: false as const, error: { code } });

/** Phase 4 queued commands may contain a prediction. It has no authority and
 * is excluded from the hardened command identity, transition and persistence. */
export function workoutCommandInput(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const { materializedState: _prediction, ...operation } = value as Record<string, unknown>;
  return operation;
}

function confirmedResult(result: unknown, operation: WorkoutSessionOperation): unknown {
  if (!result || typeof result !== "object") throw new Error("Unconfirmed workout result.");
  const response = result as { ok?: unknown; error?: { code?: unknown }; state?: unknown; currentRevision?: unknown };
  if (response.ok === true) {
    const checked = workoutOperationAcceptedResultSchema.safeParse(result);
    if (!checked.success || !equalWorkoutJson(checked.data.operation, operation)) throw new Error("Unconfirmed workout receipt.");
    return checked.data;
  }
  if (response.ok !== false || typeof response.error?.code !== "string") throw new Error("Unconfirmed workout rejection.");
  if (response.error.code === "conflict") {
    const state = workoutSessionStateSchema.safeParse(response.state);
    if (!state.success || state.data.sessionId !== operation.sessionId || state.data.revision !== response.currentRevision) throw new Error("Invalid workout conflict.");
  }
  return result;
}

/** Runs only behind verified server authentication. Reads are never supplied by
 * the caller. The commit transaction rechecks both revision and idempotency,
 * so an operation computed against a concurrently superseded read conflicts. */
export async function executeWorkoutSessionOperation(input: unknown, ownerUserId: string, repository: WorkoutCommandRepository): Promise<unknown> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ownerUserId)) return failed("unauthenticated");
  const raw = workoutCommandInput(input);
  if (raw && typeof raw === "object" && "ownerUserId" in raw && raw.ownerUserId !== ownerUserId) return failed("unauthorized");
  const parsed = workoutSessionOperationSchema.safeParse(raw);
  if (!parsed.success) return failed("invalid_input");
  const operation: WorkoutSessionOperation = { ...parsed.data, ownerUserId };
  const previous = await repository.readReceipt(ownerUserId, operation.operationId);
  if (previous) {
    if (!equalWorkoutJson(workoutCommandInput(previous.operation), operation)) return failed("idempotency_key_reuse");
    // Preserve original receipts. Validate the legacy result against the owned
    // pinned session before allowing old outbox deliveries to finish recovery.
    if ((previous.result as { protocolVersion?: unknown } | null)?.protocolVersion !== 2) {
      const legacy = previous.result as { ok?: boolean; receipt?: { receiptId?: string; operationId?: string; sessionId?: string; resultingRevision?: number; processedAt?: string }; state?: unknown };
      if (legacy?.ok === true) {
        const row = await repository.readSession(ownerUserId, operation.sessionId);
        const state = workoutSessionStateSchema.safeParse(legacy.state);
        const snapshot = workoutPrescriptionSnapshotSchema.safeParse(row?.snapshot);
        const receipt = legacy.receipt;
        if (!row || row.user_id !== ownerUserId || row.id !== operation.sessionId || !state.success || !snapshot.success
          || !workoutStateMatchesSnapshot(state.data, snapshot.data) || state.data.revision !== (operation.expectedRevision ?? 0) + 1
          || row.revision < state.data.revision || receipt?.receiptId !== operation.operationId || receipt.operationId !== operation.operationId
          || receipt.sessionId !== operation.sessionId || receipt.resultingRevision !== state.data.revision
          || !Number.isFinite(Date.parse(receipt.processedAt ?? ""))) throw new Error("Unconfirmed legacy workout receipt.");
      } else if (legacy?.ok !== false) throw new Error("Unconfirmed legacy workout result.");
      return previous.result;
    }
    return confirmedResult(previous.result, operation);
  }

  if (operation.type === "session.create") {
    if (operation.payload.snapshot.sessionId !== operation.sessionId) return failed("invalid_input");
    const initial = createInitialWorkoutSessionState(operation.payload.snapshot);
    if (!initial.ok) return failed(initial.error.code);
    const event: WorkoutSessionOperationRecord = { id: operation.operationId, sessionId: operation.sessionId,
      ownerUserId, operation, effectKey: null, inverse: null, status: "synced", undoneBy: null };
    return confirmedResult(await repository.commit(ownerUserId, operation, initial.value, event, operation.payload.snapshot), operation);
  }

  const current = await repository.readSession(ownerUserId, operation.sessionId);
  if (!current) return failed("session_not_found");
  const state = workoutSessionStateSchema.safeParse(current.state);
  const snapshot = workoutPrescriptionSnapshotSchema.safeParse(current.snapshot);
  if (!state.success || !snapshot.success || current.id !== operation.sessionId || current.user_id !== ownerUserId
    || state.data.sessionId !== operation.sessionId || snapshot.data.sessionId !== operation.sessionId
    || state.data.revision !== current.revision || !workoutStateMatchesSnapshot(state.data, snapshot.data)) throw new Error("Invalid canonical workout state.");
  if (operation.expectedRevision !== current.revision) {
    return confirmedResult(await repository.commit(ownerUserId, operation, null, null, null, { code: "conflict" }), operation);
  }
  let target: WorkoutSessionOperationRecord | undefined;
  if (operation.type === "operation.undo") {
    const rawTarget = await repository.readTarget(ownerUserId, operation.sessionId, operation.payload.targetOperationId);
    const checked = workoutSessionOperationRecordSchema.safeParse(rawTarget);
    if (checked.success && checked.data.status === "synced" && checked.data.ownerUserId === ownerUserId
      && checked.data.sessionId === operation.sessionId) target = checked.data;
  }
  const applied = applyWorkoutSessionOperation(state.data as WorkoutSessionState, operation, target);
  if (!applied.ok) return confirmedResult(await repository.commit(ownerUserId, operation, null, null, null, { code: applied.error.code }), operation);
  return confirmedResult(await repository.commit(ownerUserId, operation, applied.value.state, applied.value.event), operation);
}
