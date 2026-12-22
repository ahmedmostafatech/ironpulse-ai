import { createClient } from "@/lib/supabase/browser";
import {
  workoutPrescriptionSnapshotSchema, workoutSessionStateSchema, workoutSessionOperationRecordSchema, workoutStateMatchesSnapshot,
} from "@/domains/workout-session";
import type { StoredWorkoutSessionRecord, StoredWorkoutSessionOperationRecord } from "@/lib/offline/db";

type RemoteWorkoutSessionRow = {
  id: string; user_id: string; source_plan_id: string | null; status: StoredWorkoutSessionRecord["status"];
  snapshot: unknown; state: unknown; revision: number; started_at: string; updated_at: string; created_at: string;
  history_start_revision: number;
};
type HistoryRow = {
  operation_id: string; session_id: string; user_id: string; event: unknown;
  revision_before: number | null; revision_after: number; processed_at: string;
};

function toLocalRecord(row: RemoteWorkoutSessionRow, ownerUserId: string, expectedId?: string): StoredWorkoutSessionRecord | undefined {
  if (row.user_id !== ownerUserId || (expectedId !== undefined && row.id !== expectedId) || !Number.isSafeInteger(row.revision)
    || !Number.isSafeInteger(row.history_start_revision) || row.history_start_revision < 0 || row.history_start_revision > row.revision) return undefined;
  const snapshot = workoutPrescriptionSnapshotSchema.safeParse(row.snapshot);
  const state = workoutSessionStateSchema.safeParse(row.state);
  if (!snapshot.success || !state.success || snapshot.data.sessionId !== row.id || state.data.sessionId !== row.id
    || state.data.revision !== row.revision || state.data.status !== row.status || !workoutStateMatchesSnapshot(state.data, snapshot.data)) return undefined;
  return {
    id: row.id, owner_user_id: ownerUserId, source_plan_id: row.source_plan_id, status: row.status,
    started_at: row.started_at, snapshot: snapshot.data, state: state.data, remote_revision: row.revision,
    sync_state: "synced", created_at: row.created_at, updated_at: row.updated_at,
    history_start_revision: row.history_start_revision, history_revision: row.revision, history_complete: false, operation_history: [],
  };
}

/** A revision anchor makes separate HTTP pages a coherent accepted prefix even
 * while another device continues writing. Ordering uses the unique server revision.
 * A failed or truncated range stays explicitly incomplete. */
async function hydrateHistory(client: ReturnType<typeof createClient>, session: StoredWorkoutSessionRecord): Promise<StoredWorkoutSessionRecord> {
  const pageSize = 200;
  const history: StoredWorkoutSessionOperationRecord[] = [];
  let cursor = session.history_start_revision!;
  const anchor = session.state.revision;
  while (cursor < anchor) {
    const { data, error } = await client.from("workout_session_operations")
      .select("operation_id,session_id,user_id,event,revision_before,revision_after,processed_at")
      .eq("user_id", session.owner_user_id).eq("session_id", session.id).eq("outcome", "applied").eq("protocol_version", 2)
      .gt("revision_after", cursor).lte("revision_after", anchor).order("revision_after", { ascending: true }).limit(pageSize);
    if (error) throw error;
    const rows = data as unknown as HistoryRow[];
    if (!Array.isArray(rows) || !rows.length) break;
    for (const row of rows) {
      const event = workoutSessionOperationRecordSchema.safeParse(row.event);
      if (!event.success || row.user_id !== session.owner_user_id || row.session_id !== session.id
        || event.data.ownerUserId !== session.owner_user_id || event.data.sessionId !== session.id || event.data.id !== row.operation_id
        || event.data.status !== "synced" || row.revision_after > anchor
        || row.revision_after !== cursor + 1 || row.revision_before !== (row.revision_after === 1 ? null : cursor)
        || event.data.operation.expectedRevision !== row.revision_before
        || !Number.isFinite(Date.parse(row.processed_at))) return { ...session, operation_history: history, history_complete: false };
      cursor = row.revision_after;
      history.push({ ...event.data, status: "synced", undoneBy: null, sync_state: "synced", operation_type: event.data.operation.type,
        created_at: event.data.operation.createdAt, revision_before: row.revision_before, revision_after: row.revision_after,
        receipt_id: row.operation_id, accepted_at: row.processed_at });
    }
    if (rows.length < pageSize) break;
  }
  const byId = new Map(history.map(event => [event.id, event]));
  for (const event of history) {
    if (event.operation.type !== "operation.undo") continue;
    const target = byId.get(event.operation.payload.targetOperationId);
    if (!target || target.undoneBy) return { ...session, operation_history: history, history_complete: false };
    byId.set(target.id, { ...target, undoneBy: event.id });
  }
  return { ...session, operation_history: history.map(event => byId.get(event.id)!), history_complete: cursor === anchor };
}

async function queryRows(ownerUserId: string, query: Record<string, unknown>): Promise<StoredWorkoutSessionRecord[]> {
  const client = createClient();
  const { data: auth, error: authError } = await client.auth.getUser();
  if (authError || auth.user?.id !== ownerUserId) throw new Error("Workout account changed.");
  let request = client.from("workout_sessions")
    .select("id,user_id,source_plan_id,status,snapshot,state,revision,started_at,updated_at,created_at,history_start_revision").eq("user_id", ownerUserId);
  if (typeof query.id === "string") request = request.eq("id", query.id);
  if (typeof query.sourcePlanId === "string") request = request.eq("source_plan_id", query.sourcePlanId);
  if (query.activeOnly) request = request.in("status", ["active", "paused"]);
  const { data, error } = await request.order("updated_at", { ascending: false }).order("id", { ascending: true }).limit(10);
  if (error) throw error;
  const rows = (data as unknown as RemoteWorkoutSessionRow[])
    .map(row => toLocalRecord(row, ownerUserId, typeof query.id === "string" ? query.id : undefined))
    .filter((row): row is StoredWorkoutSessionRecord => !!row);
  return Promise.all(rows.map(row => hydrateHistory(client, row)));
}

/** Owner-scoped RLS reads; all writes use the authenticated operation API. */
export async function fetchWorkoutSession(sessionId: string, ownerUserId: string): Promise<StoredWorkoutSessionRecord | undefined> {
  return (await queryRows(ownerUserId, { id: sessionId }))[0];
}

export async function fetchLatestActiveWorkoutSessionForPlan(planId: string, dayNumber: number, ownerUserId: string): Promise<StoredWorkoutSessionRecord | undefined> {
  const rows = await queryRows(ownerUserId, { sourcePlanId: planId, activeOnly: true });
  return rows.find(row => row.snapshot.dayNumber === dayNumber);
}
