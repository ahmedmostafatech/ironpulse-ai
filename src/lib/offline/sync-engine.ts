import { createClient } from "@/lib/supabase/browser";
import { cairoDate } from "@/lib/app/date";
import {
  db,
  type DailyTrackerRecord,
  type SyncQueueRecord,
  type WorkoutLogRecord,
} from "@/lib/offline/db";

export interface WorkoutSetInput {
  workout_plan_id?: string | null;
  exercise_id?: string | null;
  exercise_slug?: string | null;
  exercise_name_en: string;
  exercise_name_ar?: string | null;
  set_number: number;
  weight_kg: number;
  reps: number;
  rpe?: number | null;
  performed_at?: string;
  notes?: string | null;
}

export interface DailyTrackerInput {
  tracked_on?: string;
  water_ml: number;
  creatine_g: number;
  protein_g: number;
  calories: number;
}

export interface SyncSummary {
  synced: number;
  failed: number;
  pending: number;
  reason?: "offline" | "sign_in_required" | "configuration_required" | "busy";
}

interface TrackerChange {
  tracked_on: string;
  water_ml_delta: number;
  creatine_g?: number;
  protein_g?: number;
  calories?: number;
}

interface ServerTracker {
  water_ml: number;
  creatine_g: number;
  protein_g: number;
  calories: number;
}

class SyncOwnershipChanged extends Error {}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const leaseKey = "queue-flush";
const leaseLifetime = 45_000;
let offlineOwnerId: string | null = null;
let authGeneration = 0;
let syncInFlight: Promise<SyncSummary> | null = null;
let listenerCount = 0;
let stopListening: (() => void) | undefined;
let kickSync: (() => void) | undefined;

/** Auth initialization may call this before enabling tracker controls. No network work occurs here. */
export function setOfflineOwner(userId: string | null): void {
  if (userId !== null && !uuidPattern.test(userId)) throw new Error("Invalid offline owner ID.");
  if (offlineOwnerId !== userId) authGeneration += 1;
  offlineOwnerId = userId;
}

export function getOfflineOwner(): string | null {
  return offlineOwnerId;
}

function getLocalDate(): string {
  return cairoDate();
}

function validDate(value = getLocalDate()): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value) {
    throw new Error("tracked_on must be a valid YYYY-MM-DD date.");
  }
  return value;
}

function nonnegative(value: number, name: string, max: number, integer = false): void {
  if (!Number.isFinite(value) || value < 0 || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`Invalid ${name}.`);
  }
}

function requireBrowser(): void {
  if (typeof window === "undefined") throw new Error("Offline writes require a browser with IndexedDB.");
}

function scheduleSync(): void {
  // Scheduling happens after the local transaction commits, never on the write's critical path.
  kickSync?.();
}

async function enqueue(
  table: SyncQueueRecord["table"],
  recordId: string,
  ownerId: string | null,
  mutationId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await db.sync_queue.add({
    kind: table === "workout_logs" ? "workout_log" : "daily_tracker",
    table,
    operation: table === "workout_logs" ? "insert" : "update",
    record_id: recordId,
    owner_user_id: ownerId,
    client_mutation_id: mutationId,
    payload: { ...payload, client_mutation_id: mutationId },
    created_at: new Date().toISOString(),
    status: ownerId ? "pending" : "blocked",
    attempts: 0,
  });
}

/** Commits a completed set and its immutable mutation in one IndexedDB transaction. */
export async function logWorkoutSet(input: WorkoutSetInput): Promise<WorkoutLogRecord> {
  requireBrowser();
  if (!input.exercise_name_en.trim() || input.exercise_name_en.length > 200) throw new Error("Invalid exercise name.");
  nonnegative(input.set_number, "set number", 10_000, true);
  if (input.set_number === 0) throw new Error("Set number must be positive.");
  nonnegative(input.weight_kg, "weight", 99_999.99);
  nonnegative(input.reps, "reps", 10_000, true);
  if (input.rpe != null && (!Number.isFinite(input.rpe) || input.rpe < 1 || input.rpe > 10)) throw new Error("Invalid RPE.");
  if (input.performed_at && !Number.isFinite(Date.parse(input.performed_at))) throw new Error("Invalid performed_at.");
  if (input.notes && input.notes.length > 2000) throw new Error("Workout notes are too long.");
  const ownerId = offlineOwnerId;
  const id = crypto.randomUUID();
  const record: WorkoutLogRecord = {
    ...input,
    id,
    client_mutation_id: id,
    owner_user_id: ownerId,
    performed_at: input.performed_at ?? new Date().toISOString(),
    sync_state: ownerId ? "pending" : "local_only",
  };
  await db.transaction("rw", db.workout_logs, db.sync_queue, async () => {
    await db.workout_logs.add(record);
    await enqueue("workout_logs", id, ownerId, id, record as unknown as Record<string, unknown>);
  });
  scheduleSync();
  return record;
}

/** A tombstone immediately hides the set; FIFO deletion survives offline retries. */
export async function undoWorkoutSet(id: string): Promise<void> {
  requireBrowser();
  await db.transaction("rw", db.workout_logs, db.sync_queue, async () => {
    const record = await db.workout_logs.get(id);
    if (!record || record.owner_user_id !== offlineOwnerId || record.is_deleted) return;
    const mutationId = crypto.randomUUID();
    await db.workout_logs.update(id, { is_deleted: true, sync_state: offlineOwnerId ? "pending" : "local_only" });
    await db.sync_queue.add({
      kind: "workout_log", table: "workout_logs", operation: "delete", record_id: id,
      owner_user_id: offlineOwnerId, payload: { id }, client_mutation_id: mutationId,
      status: offlineOwnerId ? "pending" : "blocked", attempts: 0, created_at: new Date().toISOString(),
    });
  });
  scheduleSync();
}

type TrackerTransform = (current: DailyTrackerRecord) => TrackerChange;

async function changeTracker(trackedOn: string, transform: TrackerTransform): Promise<DailyTrackerRecord> {
  requireBrowser();
  const ownerId = offlineOwnerId;
  const id = `${ownerId ?? "local"}:${trackedOn}`;
  const mutationId = crypto.randomUUID();
  const record = await db.transaction("rw", db.daily_trackers, db.sync_queue, async () => {
    const current: DailyTrackerRecord = (await db.daily_trackers.get(id)) ?? {
      id, owner_user_id: ownerId, tracked_on: trackedOn,
      water_ml: 0, creatine_g: 0, creatine_taken: false, protein_g: 0, calories: 0,
      sync_state: "local_only",
    };
    const change = transform(current);
    if (!Number.isInteger(change.water_ml_delta) || Math.abs(change.water_ml_delta) > 1_000_000) {
      throw new Error("Water change exceeds the sync limit.");
    }
    const next: DailyTrackerRecord = {
      ...current,
      water_ml: current.water_ml + change.water_ml_delta,
      creatine_g: change.creatine_g ?? current.creatine_g,
      protein_g: change.protein_g ?? current.protein_g,
      calories: change.calories ?? current.calories,
      client_mutation_id: mutationId,
      sync_state: ownerId ? "pending" : "local_only",
      synced_at: undefined,
    };
    nonnegative(next.water_ml, "water_ml", 2_000_000_000, true);
    next.creatine_taken = next.creatine_g > 0;
    await db.daily_trackers.put(next);
    await enqueue("daily_trackers", id, ownerId, mutationId, change as unknown as Record<string, unknown>);
    return next;
  });
  scheduleSync();
  return record;
}

/** Atomic increments prevent two rapid taps or two tabs from losing a glass of water. */
export function incrementWater(amountMl = 250, trackedOn?: string): Promise<DailyTrackerRecord> {
  nonnegative(amountMl, "water increment", 100_000, true);
  const day = validDate(trackedOn);
  return changeTracker(day, () => ({ tracked_on: day, water_ml_delta: amountMl }));
}

/** Without `taken`, toggles the current IndexedDB value; the queued change sets the chosen grams. */
export function toggleCreatine(taken?: boolean, grams = 5, trackedOn?: string): Promise<DailyTrackerRecord> {
  nonnegative(grams, "creatine grams", 100);
  const day = validDate(trackedOn);
  return changeTracker(day, (current) => ({
    tracked_on: day, water_ml_delta: 0,
    creatine_g: (taken ?? !(current.creatine_g > 0)) ? grams : 0,
  }));
}

/** Compatibility API: hydration becomes a delta; nutrition values use explicit assignments. */
export function saveDailyTracker(input: DailyTrackerInput): Promise<DailyTrackerRecord> {
  nonnegative(input.water_ml, "water_ml", 2_000_000_000, true);
  nonnegative(input.creatine_g, "creatine_g", 100);
  nonnegative(input.protein_g, "protein_g", 9999.99);
  nonnegative(input.calories, "calories", 100_000, true);
  const day = validDate(input.tracked_on);
  return changeTracker(day, (current) => ({
    tracked_on: day, water_ml_delta: input.water_ml - current.water_ml,
    creatine_g: input.creatine_g, protein_g: input.protein_g, calories: input.calories,
  }));
}

/** Assigns nutrition without replacing hydration changes from another tab. */
export function saveNutrition(proteinG: number, calories: number, trackedOn?: string): Promise<DailyTrackerRecord> {
  nonnegative(proteinG, "protein_g", 9999.99);
  nonnegative(calories, "calories", 100_000, true);
  const day = validDate(trackedOn);
  return changeTracker(day, () => ({ tracked_on: day, water_ml_delta: 0, protein_g: proteinG, calories }));
}

function online(): boolean {
  return typeof window !== "undefined" && navigator.onLine;
}

async function summary(reason?: SyncSummary["reason"]): Promise<SyncSummary> {
  return { synced: 0, failed: 0, pending: typeof window === "undefined" ? 0 : await db.sync_queue.count(), reason };
}

async function prepareLegacyTracker(
  client: ReturnType<typeof createClient>, item: SyncQueueRecord, ensureOwnership: () => Promise<void>,
): Promise<void> {
  if (!item.payload.legacy_snapshot) return;
  const { data, error } = await client.from("daily_trackers").select("water_ml")
    .eq("user_id", item.owner_user_id!).eq("tracked_on", item.payload.tracked_on as string)
    .abortSignal(AbortSignal.timeout(15_000)).maybeSingle();
  if (error) throw error;
  await ensureOwnership();
  const payload = {
    tracked_on: item.payload.tracked_on,
    water_ml_delta: Number(item.payload.water_ml) - Number(data?.water_ml ?? 0),
    creatine_g: item.payload.creatine_g,
    protein_g: item.payload.protein_g,
    calories: item.payload.calories,
    client_mutation_id: item.client_mutation_id,
  };
  // Persist the conversion before sending so even a response lost during an upgrade is retryable.
  await db.sync_queue.update(item.id!, { payload });
  item.payload = payload;
}

async function writeMutation(
  client: ReturnType<typeof createClient>, item: SyncQueueRecord, ensureOwnership: () => Promise<void>,
): Promise<ServerTracker | null> {
  if (item.table === "workout_logs") {
    if (item.operation === "delete") {
      const { error } = await client.from("workout_logs").delete().eq("id", item.record_id)
        .eq("user_id", item.owner_user_id!).abortSignal(AbortSignal.timeout(15_000));
      if (error) throw error;
      return null;
    }
    const record = item.payload as unknown as WorkoutLogRecord;
    const { error } = await client.from("workout_logs").upsert({
      id: record.id,
      client_mutation_id: item.client_mutation_id,
      user_id: item.owner_user_id,
      workout_plan_id: record.workout_plan_id && uuidPattern.test(record.workout_plan_id) ? record.workout_plan_id : null,
      exercise_id: record.exercise_id && uuidPattern.test(record.exercise_id) ? record.exercise_id : null,
      exercise_name_en: record.exercise_name_en,
      exercise_name_ar: record.exercise_name_ar ?? null,
      set_number: record.set_number,
      weight_kg: record.weight_kg,
      reps: record.reps,
      rpe: record.rpe ?? null,
      performed_at: record.performed_at,
      notes: record.notes ?? null,
    }, { onConflict: "id" }).abortSignal(AbortSignal.timeout(15_000));
    if (error) throw error;
    return null;
  }
  await prepareLegacyTracker(client, item, ensureOwnership);
  await ensureOwnership();
  const payload = item.payload;
  const { data, error } = await client.rpc("apply_daily_tracker_mutation", {
    p_user_id: item.owner_user_id,
    p_client_mutation_id: item.client_mutation_id,
    p_tracked_on: payload.tracked_on,
    p_water_ml_delta: payload.water_ml_delta ?? 0,
    p_creatine_g: payload.creatine_g ?? null,
    p_protein_g: payload.protein_g ?? null,
    p_calories: payload.calories ?? null,
  }).abortSignal(AbortSignal.timeout(15_000));
  if (error) throw error;
  return data as ServerTracker | null;
}

async function acknowledge(item: SyncQueueRecord, remote: ServerTracker | null): Promise<void> {
  await db.transaction("rw", db.sync_queue, db.workout_logs, db.daily_trackers, async () => {
    await db.sync_queue.delete(item.id!);
    if (item.table === "workout_logs") {
      await db.workout_logs.update(item.record_id, { sync_state: "synced", synced_at: new Date().toISOString() });
      return;
    }
    const local = await db.daily_trackers.get(item.record_id);
    if (!local) return;
    const remaining = await db.sync_queue.where("record_id").equals(item.record_id)
      .filter((entry) => entry.owner_user_id === item.owner_user_id).sortBy("id");
    if (remote && [remote.water_ml, remote.creatine_g, remote.protein_g, remote.calories]
      .every((value) => typeof value === "number" && Number.isFinite(value))) {
      // Rebase unsent optimistic changes on the acknowledged server state, preserving rapid taps.
      const totals = { water_ml: remote.water_ml, creatine_g: remote.creatine_g,
        protein_g: remote.protein_g, calories: remote.calories };
      for (const pending of remaining) {
        totals.water_ml = Math.max(0, totals.water_ml + Number(pending.payload.water_ml_delta ?? 0));
        if (pending.payload.creatine_g != null) totals.creatine_g = Number(pending.payload.creatine_g);
        if (pending.payload.protein_g != null) totals.protein_g = Number(pending.payload.protein_g);
        if (pending.payload.calories != null) totals.calories = Number(pending.payload.calories);
      }
      Object.assign(local, totals, { creatine_taken: totals.creatine_g > 0 });
    }
    local.sync_state = remaining.length ? "pending" : "synced";
    local.synced_at = remaining.length ? undefined : new Date().toISOString();
    await db.daily_trackers.put(local);
  });
}

async function flushOwnedQueue(): Promise<SyncSummary> {
  if (!online()) return summary("offline");
  // Empty queues and guest-only changes need no remote Auth lookup. Still verify
  // the session with getUser before sending any account's pending mutations.
  const queue = offlineOwnerId
    ? db.sync_queue.where("owner_user_id").equals(offlineOwnerId)
    : db.sync_queue.filter((item) => item.owner_user_id !== null);
  const head = await queue.first();
  if (!head) return { synced: 0, failed: 0, pending: 0 };
  if ((head.next_retry_at ?? 0) > Date.now()) return summary();
  let client: ReturnType<typeof createClient>;
  try { client = createClient(); } catch { return summary("configuration_required"); }
  const generation = authGeneration;
  let userId: string;
  try {
    const { data, error } = await client.auth.getUser();
    if (error || !data.user) return summary("sign_in_required");
    userId = data.user.id;
  } catch { return summary("sign_in_required"); }
  if (generation !== authGeneration) return summary("sign_in_required");

  const leaseOwner = crypto.randomUUID();
  const acquired = await db.transaction("rw", db.sync_meta, async () => {
    const lease = await db.sync_meta.get(leaseKey);
    if (lease && lease.expires_at > Date.now()) return false;
    await db.sync_meta.put({ key: leaseKey, owner: leaseOwner, expires_at: Date.now() + leaseLifetime });
    return true;
  });
  if (!acquired) return summary("busy");
  let leaseLost = false;
  const heartbeat = window.setInterval(() => {
    void db.transaction("rw", db.sync_meta, async () => {
      const lease = await db.sync_meta.get(leaseKey);
      if (lease?.owner !== leaseOwner) { leaseLost = true; return; }
      await db.sync_meta.update(leaseKey, { expires_at: Date.now() + leaseLifetime });
    }).catch(() => { leaseLost = true; });
  }, 10_000);
  let synced = 0;
  let failed = 0;
  const ensureOwnership = async () => {
    const lease = await db.sync_meta.get(leaseKey);
    if (!online() || generation !== authGeneration || lease?.owner !== leaseOwner || lease.expires_at <= Date.now()) {
      throw new SyncOwnershipChanged("The account or sync lease changed.");
    }
  };
  try {
    // IDs record commit order; failed head entries block later writes to preserve chronology.
    while (online() && generation === authGeneration && !leaseLost) {
      const lease = await db.sync_meta.get(leaseKey);
      if (lease?.owner !== leaseOwner || lease.expires_at <= Date.now()) break;
      const item = await db.sync_queue.orderBy("id").filter((entry) => entry.owner_user_id === userId).first();
      if (!item || item.status === "blocked" || (item.next_retry_at ?? 0) > Date.now()) break;
      try {
        await db.sync_queue.update(item.id!, { status: "syncing" });
        // IDB operations yield to auth events. Recheck after claiming, just before sending.
        await ensureOwnership();
        const remote = await writeMutation(client, item, ensureOwnership);
        // A suspended tab may lose its lease while a request is in flight. Replaying the
        // mutation is safe; acknowledging an old response over a successor's state is not.
        if ((await db.sync_meta.get(leaseKey))?.owner !== leaseOwner) break;
        await acknowledge(item, remote);
        synced += 1;
      } catch (cause) {
        if (cause instanceof SyncOwnershipChanged) {
          await db.sync_queue.update(item.id!, { status: "pending" });
          break;
        }
        failed += 1;
        const attempts = item.attempts + 1;
        const delay = Math.min(60_000, 1000 * 2 ** Math.min(attempts, 6));
        await db.sync_queue.update(item.id!, {
          status: "failed", attempts, next_retry_at: Date.now() + delay,
          last_error: cause instanceof Error ? cause.message.slice(0, 300) : "Server sync failed.",
        });
        break;
      }
    }
    return { synced, failed, pending: await db.sync_queue.where("owner_user_id").equals(userId).count() };
  } finally {
    window.clearInterval(heartbeat);
    await db.transaction("rw", db.sync_meta, async () => {
      if ((await db.sync_meta.get(leaseKey))?.owner === leaseOwner) await db.sync_meta.delete(leaseKey);
    });
  }
}

/** Drains the current account's FIFO queue; retries reuse the original mutation UUID. */
export function syncPendingMutations(): Promise<SyncSummary> {
  if (!syncInFlight) {
    syncInFlight = (async () => {
      if (typeof navigator !== "undefined" && navigator.locks) {
        return navigator.locks.request("ironpulse-ai-sync", { ifAvailable: true }, async (lock) =>
          lock ? flushOwnedQueue() : summary("busy"));
      }
      return flushOwnedQueue();
    })().finally(() => { syncInFlight = null; });
  }
  return syncInFlight;
}

/** Ref-counted startup hook: reconnects, auth changes, and new writes trigger background work. */
export function registerOnlineSync(): () => void {
  if (typeof window === "undefined") return () => undefined;
  listenerCount += 1;
  if (!stopListening) {
    let disposed = false;
    let timer: number | undefined;
    let running = false;
    let rerunRequested = false;
    const run = () => {
      if (disposed) return;
      if (running) { rerunRequested = true; return; }
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        if (disposed || !online()) return;
        running = true;
        rerunRequested = false;
        void syncPendingMutations().then((result) => {
          running = false;
          if (rerunRequested) { run(); return; }
          if (!disposed && result.pending && result.reason !== "sign_in_required" && result.reason !== "configuration_required") {
            timer = window.setTimeout(() => { timer = undefined; run(); }, result.failed ? 2000 : 10_000);
          }
        }).catch(() => {
          running = false;
          if (!disposed) timer = window.setTimeout(() => { timer = undefined; run(); }, 10_000);
        });
      }, 0);
    };
    kickSync = run;
    window.addEventListener("online", run);
    let unsubscribe: (() => void) | undefined;
    try {
      const client = createClient();
      const { data: { subscription } } = client.auth.onAuthStateChange((_event, session) => {
        if (disposed) return;
        setOfflineOwner(session?.user.id ?? null);
        // Supabase auth callbacks must finish before calling another auth method.
        run();
      });
      unsubscribe = () => subscription.unsubscribe();
    } catch { /* Guest logging works without Supabase configuration. */ }
    run();
    stopListening = () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener("online", run);
      unsubscribe?.();
      kickSync = undefined;
    };
  }
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    listenerCount -= 1;
    if (listenerCount === 0) { stopListening?.(); stopListening = undefined; }
  };
}
