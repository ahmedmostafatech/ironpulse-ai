import { createClient } from "@/lib/supabase/browser";
import { validateWorkoutPrescriptionSnapshot, type WorkoutSessionState } from "@/domains/workout-session";
import type { StoredWorkoutSessionRecord } from "@/lib/offline/db";

type RemoteWorkoutSessionRow = {
  id: string;
  user_id: string;
  source_plan_id: string | null;
  status: StoredWorkoutSessionRecord["status"];
  snapshot: unknown;
  state: unknown;
  revision: number;
  started_at: string;
  updated_at: string;
  created_at: string;
};

function toLocalRecord(row: RemoteWorkoutSessionRow, ownerUserId: string, expectedId?: string): StoredWorkoutSessionRecord | undefined {
  if (row.user_id !== ownerUserId || (expectedId !== undefined && row.id !== expectedId) || !Number.isSafeInteger(row.revision)) return undefined;
  const snapshot = validateWorkoutPrescriptionSnapshot(row.snapshot as never);
  if (!snapshot.ok || !row.state || typeof row.state !== "object") return undefined;
  const state = row.state as WorkoutSessionState;
  if (state.sessionId !== row.id || state.revision !== row.revision || state.status !== row.status) return undefined;
  return {
    id: row.id,
    owner_user_id: ownerUserId,
    source_plan_id: row.source_plan_id,
    status: row.status,
    started_at: row.started_at,
    snapshot: snapshot.value,
    state,
    remote_revision: row.revision,
    sync_state: "synced",
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function queryRows(ownerUserId: string, query: Record<string, unknown>): Promise<StoredWorkoutSessionRecord[]> {
  const client = createClient();
  let request = client.from("workout_sessions").select("id,user_id,source_plan_id,status,snapshot,state,revision,started_at,updated_at,created_at").eq("user_id", ownerUserId);
  if (typeof query.id === "string") request = request.eq("id", query.id);
  if (typeof query.sourcePlanId === "string") request = request.eq("source_plan_id", query.sourcePlanId);
  if (query.activeOnly) request = request.in("status", ["active", "paused"]);
  const { data, error } = await request.order("updated_at", { ascending: false }).limit(10);
  if (error) throw error;
  return (data as unknown as RemoteWorkoutSessionRow[]).map((row) => toLocalRecord(row, ownerUserId, typeof query.id === "string" ? query.id : undefined)).filter((row): row is StoredWorkoutSessionRecord => !!row);
}

/** Reads only owner-scoped rows. Writes still go through the revision-checked RPC. */
export async function fetchWorkoutSession(sessionId: string, ownerUserId: string): Promise<StoredWorkoutSessionRecord | undefined> {
  return (await queryRows(ownerUserId, { id: sessionId }))[0];
}

/** Finds an unfinished session for a plan so another device can recover it. */
export async function fetchLatestActiveWorkoutSessionForPlan(planId: string, dayNumber: number, ownerUserId: string): Promise<StoredWorkoutSessionRecord | undefined> {
  const rows = await queryRows(ownerUserId, { sourcePlanId: planId, activeOnly: true });
  return rows.find((row) => row.snapshot.dayNumber === dayNumber);
}
