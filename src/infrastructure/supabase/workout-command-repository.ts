import type { WorkoutSessionOperation, WorkoutSessionOperationRecord, WorkoutSessionState, WorkoutPrescriptionSnapshot } from "../../domains/workout-session";

type QueryResult = { data: unknown; error: unknown };
interface ReadQuery extends PromiseLike<QueryResult> {
  eq(column: string, value: string): ReadQuery;
  maybeSingle(): PromiseLike<QueryResult>;
}
/** The admin client stays in server-only callers; this module contains no key. */
export interface WorkoutCommandClient {
  from(table: string): { select(columns: string): ReadQuery };
  rpc(name: string, args: Record<string, unknown>): PromiseLike<QueryResult>;
}

export interface CanonicalWorkoutSessionRow {
  id: string;
  user_id: string;
  snapshot: unknown;
  state: unknown;
  revision: number;
  history_start_revision: number | null;
}

export function createSupabaseWorkoutCommandRepository(client: WorkoutCommandClient) {
  return {
    async readReceipt(ownerUserId: string, operationId: string): Promise<{ operation: unknown; result: unknown } | undefined> {
      const { data, error } = await client.from("workout_session_operations").select("operation,result")
        .eq("user_id", ownerUserId).eq("operation_id", operationId).maybeSingle();
      if (error) throw new Error("Workout receipt read failed.");
      return data ? data as { operation: unknown; result: unknown } : undefined;
    },
    async readSession(ownerUserId: string, sessionId: string): Promise<CanonicalWorkoutSessionRow | undefined> {
      const { data, error } = await client.from("workout_sessions").select("id,user_id,snapshot,state,revision,history_start_revision")
        .eq("user_id", ownerUserId).eq("id", sessionId).maybeSingle();
      if (error) throw new Error("Workout state read failed.");
      if (!data) return undefined;
      const row = data as CanonicalWorkoutSessionRow;
      if (row.id !== sessionId || row.user_id !== ownerUserId) throw new Error("Unexpected workout owner.");
      return row;
    },
    async readTarget(ownerUserId: string, sessionId: string, operationId: string): Promise<unknown | undefined> {
      const { data, error } = await client.from("workout_session_operations").select("event")
        .eq("user_id", ownerUserId).eq("session_id", sessionId).eq("operation_id", operationId)
        .eq("outcome", "applied").maybeSingle();
      if (error) throw new Error("Workout history read failed.");
      return data ? (data as { event?: unknown }).event ?? undefined : undefined;
    },
    async commit(ownerUserId: string, operation: WorkoutSessionOperation, state: WorkoutSessionState | null,
      event: WorkoutSessionOperationRecord | null, snapshot: WorkoutPrescriptionSnapshot | null = null,
      error: { code: string } | null = null): Promise<unknown> {
      const response = await client.rpc("commit_workout_session_operation", {
        p_owner: ownerUserId, p_operation: operation, p_state: state, p_event: event,
        p_snapshot: snapshot, p_error: error,
      });
      if (response.error) throw new Error("Workout operation persistence failed.");
      return response.data;
    },
  };
}

export type WorkoutCommandRepository = ReturnType<typeof createSupabaseWorkoutCommandRepository>;
