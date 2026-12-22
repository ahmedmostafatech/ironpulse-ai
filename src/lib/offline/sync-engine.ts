import { createClient } from "@/lib/supabase/browser";
import { cairoDate } from "@/lib/app/date";
import {
  db,
  type DailyTrackerRecord,
  type SyncQueueRecord,
  type WorkoutLogRecord,
  type StoredWorkoutSessionRecord,
} from "@/lib/offline/db";
import {
  profileUpdateCommandSchema,
  type ProfileUpdateCommand,
  type ProfileUpdateReceipt,
} from "@/application/commands/profile-command";
import { profileCommandResultSchema } from "@/infrastructure/supabase/profile-command-repository";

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
  conflicts?: number;
  permanentFailures?: number;
  reason?: "offline" | "sign_in_required" | "configuration_required" | "busy";
}

export interface SyncDiagnostics {
  pending: number;
  inFlight: number;
  retryWait: number;
  synced: number;
  conflicts: number;
  permanentFailures: number;
  cancelled: number;
  lastSuccessfulSyncAt: string | null;
  lastErrorClassification: string | null;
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

interface WorkoutSessionReceipt {
  receiptId: string;
  operationId: string;
  sessionId: string;
  resultingRevision: number;
  state: StoredWorkoutSessionRecord["state"];
}

class SyncOwnershipChanged extends Error {}
type SyncErrorClass = NonNullable<SyncQueueRecord["last_error_classification"]>;
type SyncReceipt = ProfileUpdateReceipt | WorkoutSessionReceipt;

class SyncDeliveryError extends Error {
  constructor(
    readonly classification: SyncErrorClass,
    message: string,
    readonly retryAfterMs?: number,
    readonly receipt?: SyncReceipt,
    readonly details?: Record<string, unknown>,
  ) { super(message); }
}

const allowedTransitions: Record<SyncQueueRecord["status"], readonly SyncQueueRecord["status"][]> = {
  pending: ["in_flight", "cancelled"],
  in_flight: ["synced", "retry_wait", "conflict", "permanent_failure"],
  retry_wait: ["in_flight", "cancelled"],
  synced: [],
  conflict: [],
  permanent_failure: [],
  cancelled: [],
};

export function assertOutboxTransition(from: SyncQueueRecord["status"], to: SyncQueueRecord["status"]): void {
  if (!allowedTransitions[from].includes(to)) throw new Error(`Invalid outbox transition: ${from} -> ${to}.`);
}

async function transitionOutboxRecord(
  id: number,
  to: SyncQueueRecord["status"],
  changes: Partial<SyncQueueRecord> = {},
): Promise<void> {
  const current = await db.sync_queue.get(id);
  if (!current) throw new Error("Outbox record disappeared during a state transition.");
  assertOutboxTransition(current.status, to);
  await db.sync_queue.update(id, { ...changes, status: to });
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const leaseKey = "queue-flush";
const diagnosticsKey = (ownerId: string) => `queue-status:${ownerId}`;
const leaseLifetime = 45_000;
let offlineOwnerId: string | null = null;
let authGeneration = 0;
let syncInFlight: Promise<SyncSummary> | null = null;
let listenerCount = 0;
let stopListening: (() => void) | undefined;
let kickSync: (() => void) | undefined;

function notifySyncState(): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new Event("ironpulse:sync-state"));
  }
}

/** Auth initialization may call this before enabling tracker controls. No network work occurs here. */
export function setOfflineOwner(userId: string | null): void {
  if (userId !== null && !uuidPattern.test(userId)) throw new Error("Invalid offline owner ID.");
  if (offlineOwnerId !== userId) authGeneration += 1;
  offlineOwnerId = userId;
  if (userId) void wakeAuthenticationRetries(userId).catch(() => undefined);
}

export function getOfflineOwner(): string | null {
  return offlineOwnerId;
}

/** Authentication events release commands paused by an expired session. */
export async function wakeAuthenticationRetries(ownerId: string): Promise<void> {
  await db.sync_queue.where("owner_user_id").equals(ownerId)
    .filter(item => item.status === "retry_wait" && item.last_error_classification === "authentication")
    .modify({ next_retry_at: 0 });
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
    status: ownerId ? "pending" : "cancelled",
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
      status: offlineOwnerId ? "pending" : "cancelled", attempts: 0, created_at: new Date().toISOString(),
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
  const rows = typeof window !== "undefined" && offlineOwnerId
    ? await db.sync_queue.where("owner_user_id").equals(offlineOwnerId).toArray() : [];
  return {
    synced: 0,
    failed: 0,
    pending: rows.filter(row => activeStatus(row.status)).length,
    conflicts: rows.filter(row => row.status === "conflict").length,
    permanentFailures: rows.filter(row => row.status === "permanent_failure").length,
    reason,
  };
}

function activeStatus(status: SyncQueueRecord["status"]): boolean {
  return status === "pending" || status === "in_flight" || status === "retry_wait";
}

function relatedMutation(left: SyncQueueRecord, right: SyncQueueRecord): boolean {
  return left.owner_user_id === right.owner_user_id && left.table === right.table && left.record_id === right.record_id;
}

function hasUnresolvedPredecessor(item: SyncQueueRecord, rows: SyncQueueRecord[]): boolean {
  return rows.some(previous => previous.id !== undefined && item.id !== undefined && previous.id < item.id!
    && relatedMutation(previous, item)
    && (activeStatus(previous.status) || previous.status === "conflict" || previous.status === "permanent_failure"));
}

function nextEligible(rows: SyncQueueRecord[], now = Date.now()): SyncQueueRecord | undefined {
  return rows.find(item => (item.status === "pending" || item.status === "retry_wait")
    && (item.next_retry_at ?? 0) <= now && !hasUnresolvedPredecessor(item, rows));
}

function retryAfterMilliseconds(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  const parsed = Number.isFinite(seconds) && seconds >= 0 ? now + seconds * 1000 : Date.parse(header);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.max(0, Math.min(24 * 60 * 60 * 1000, parsed - now));
}

export function retryDelayMilliseconds(attempt: number, random = Math.random(), retryAfterMs?: number): number {
  const exponent = Math.max(0, Math.min(12, Math.trunc(attempt) - 1));
  const backoff = Math.min(60 * 60 * 1000, 1_000 * 2 ** exponent);
  const jittered = Math.round(backoff * (0.75 + Math.max(0, Math.min(1, random)) * 0.5));
  return Math.max(jittered, Math.min(24 * 60 * 60 * 1000, retryAfterMs ?? 0));
}

export async function getSyncDiagnostics(ownerId = offlineOwnerId): Promise<SyncDiagnostics> {
  const rows = ownerId ? await db.sync_queue.where("owner_user_id").equals(ownerId).toArray() : [];
  const meta = ownerId ? await db.sync_meta.get(diagnosticsKey(ownerId)) : undefined;
  return {
    pending: rows.filter(row => row.status === "pending").length,
    inFlight: rows.filter(row => row.status === "in_flight").length,
    retryWait: rows.filter(row => row.status === "retry_wait").length,
    synced: rows.filter(row => row.status === "synced").length,
    conflicts: rows.filter(row => row.status === "conflict").length,
    permanentFailures: rows.filter(row => row.status === "permanent_failure").length,
    cancelled: rows.filter(row => row.status === "cancelled").length,
    lastSuccessfulSyncAt: meta?.last_success_at ?? null,
    lastErrorClassification: meta?.last_error_classification ?? null,
  };
}

/** IndexedDB transaction is the cross-tab fallback when Web Locks are unavailable. */
export async function acquireSyncLease(ownerToken: string, now = Date.now()): Promise<boolean> {
  return db.transaction("rw", db.sync_meta, async () => {
    const lease = await db.sync_meta.get(leaseKey);
    if (lease?.owner && (lease.expires_at ?? 0) > now) return false;
    await db.sync_meta.put({ ...lease, key: leaseKey, owner: ownerToken, expires_at: now + leaseLifetime });
    return true;
  });
}

async function wakeTime(ownerId: string): Promise<number | null> {
  const rows = (await db.sync_queue.where("owner_user_id").equals(ownerId).toArray()).sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  const eligible = rows.filter(item => !hasUnresolvedPredecessor(item, rows)
    && (item.status === "pending" || item.status === "retry_wait" || item.status === "in_flight"));
  if (!eligible.length) return null;
  return Math.min(...eligible.map(item => item.status === "in_flight"
    ? item.claim_expires_at ?? Date.now() + leaseLifetime
    : item.next_retry_at ?? 0));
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

async function deliverProfileCommand(
  item: SyncQueueRecord,
  ensureOwnership: () => Promise<void>,
): Promise<ProfileUpdateReceipt> {
  let command: ProfileUpdateCommand;
  try { command = profileUpdateCommandSchema.parse(item.payload); }
  catch { throw new SyncDeliveryError("validation", "invalid_command"); }
  if (command.commandId !== item.client_mutation_id || command.commandType !== item.command_type
    || item.owner_user_id === null || (command.userId && command.userId !== item.owner_user_id)) {
    throw new SyncDeliveryError("validation", "command_identity_mismatch");
  }
  await ensureOwnership();
  let response: Response;
  try {
    response = await fetch("/api/commands/profile", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new SyncDeliveryError("network", "network_error");
  }
  if (response.status === 401) throw new SyncDeliveryError("authentication", "authentication_required");
  if (response.status === 408) throw new SyncDeliveryError("network", "request_timeout", retryAfterMilliseconds(response.headers.get("retry-after")));
  if (response.status === 429) throw new SyncDeliveryError("server", "rate_limited", retryAfterMilliseconds(response.headers.get("retry-after")));
  if (response.status >= 500) throw new SyncDeliveryError("server", "server_error", retryAfterMilliseconds(response.headers.get("retry-after")));

  let value: unknown;
  try { value = await response.json(); }
  catch { throw new SyncDeliveryError("invalid_response", "malformed_response"); }
  const parsed = profileCommandResultSchema.safeParse(value);
  if (!parsed.success) throw new SyncDeliveryError("invalid_response", "unexpected_response");
  const result = parsed.data;
  const receipt = result.ok ? result.value.receipt : result.receipt;
  if (receipt && (receipt.commandId !== command.commandId || receipt.userId !== item.owner_user_id
    || receipt.commandType !== command.commandType || receipt.commandCreatedAt !== command.createdAt)) {
    throw new SyncDeliveryError("invalid_response", "receipt_identity_mismatch");
  }
  if (result.ok) {
    const expectedResult = command.expectedRevision === null ? 1 : command.expectedRevision + 1;
    if (response.status !== 200 || !receipt || receipt.outcome !== "applied"
      || receipt.resultingRevision !== expectedResult) {
      throw new SyncDeliveryError("invalid_response", "receipt_result_mismatch");
    }
    return receipt;
  }
  if (result.error.code === "conflict" && receipt?.outcome === "conflict") {
    throw new SyncDeliveryError("conflict", "revision_conflict", undefined, receipt,
      result.error.details ? { ...result.error.details } : undefined);
  }
  if (result.error.code === "persistence_failure") {
    throw new SyncDeliveryError("persistence", "outcome_unconfirmed", retryAfterMilliseconds(response.headers.get("retry-after")));
  }
  if (result.error.code === "unauthenticated") {
    throw new SyncDeliveryError("authentication", "authentication_required");
  }
  if (result.error.code === "conflict") {
    throw new SyncDeliveryError("invalid_response", "conflict_receipt_missing");
  }
  if (result.error.code === "unauthorized") {
    throw new SyncDeliveryError("authentication", "authentication_owner_changed");
  }
  if (result.error.code === "invalid_input") {
    throw new SyncDeliveryError("validation", result.error.code);
  }
  if (receipt && receipt.outcome === "rejected") {
    throw new SyncDeliveryError("validation", result.error.code, undefined, receipt);
  }
  if (response.status === 401) throw new SyncDeliveryError("authentication", "authentication_required");
  throw new SyncDeliveryError("invalid_response", "unclassified_command_failure");
}

/** Sends a revision-checked workout operation through the server RPC. The
 * operation UUID is the idempotency key, so a lost response can be retried
 * without applying the set/transition twice. */
async function deliverWorkoutSessionOperation(
  client: ReturnType<typeof createClient>,
  item: SyncQueueRecord,
  ensureOwnership: () => Promise<void>,
): Promise<WorkoutSessionReceipt> {
  const operation = item.payload;
  if (item.owner_user_id === null || typeof operation !== "object" || operation === null
    || operation.operationId !== item.client_mutation_id || operation.sessionId !== item.record_id
    || operation.ownerUserId !== item.owner_user_id) {
    throw new SyncDeliveryError("validation", "workout_operation_identity_mismatch");
  }
  await ensureOwnership();
  const { data, error } = await client.rpc("apply_workout_session_operation", {
    p_session_id: item.record_id,
    p_operation: operation,
  }).abortSignal(AbortSignal.timeout(15_000));
  if (error) throw error;
  const result = data as unknown;
  if (!result || typeof result !== "object") throw new SyncDeliveryError("invalid_response", "malformed_workout_receipt");
  const value = result as Record<string, unknown>;
  const receipt = value.receipt as Record<string, unknown> | undefined;
  const state = value.state as StoredWorkoutSessionRecord["state"] | undefined;
  if (value.ok === false) {
    const errorValue = value.error as Record<string, unknown> | undefined;
    const code = typeof errorValue?.code === "string" ? errorValue.code : "workout_operation_rejected";
    if (code === "conflict" || code === "revision_conflict") {
      throw new SyncDeliveryError("conflict", code, undefined, undefined,
        { remoteState: value.state, currentRevision: value.currentRevision });
    }
    throw new SyncDeliveryError("validation", code);
  }
  if (!receipt || receipt.operationId !== item.client_mutation_id || receipt.sessionId !== item.record_id
    || typeof receipt.resultingRevision !== "number" || !state) {
    throw new SyncDeliveryError("invalid_response", "workout_receipt_mismatch");
  }
  return {
    receiptId: typeof receipt.receiptId === "string" ? receipt.receiptId : item.client_mutation_id,
    operationId: receipt.operationId as string,
    sessionId: receipt.sessionId as string,
    resultingRevision: receipt.resultingRevision as number,
    state,
  };
}

async function writeMutation(
  client: ReturnType<typeof createClient>, item: SyncQueueRecord, ensureOwnership: () => Promise<void>,
): Promise<ServerTracker | ProfileUpdateReceipt | WorkoutSessionReceipt | null> {
  if (item.kind === "profile_command") return deliverProfileCommand(item, ensureOwnership);
  if (item.kind === "workout_session_operation") return deliverWorkoutSessionOperation(client, item, ensureOwnership);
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

async function acknowledge(
  item: SyncQueueRecord, remote: ServerTracker | ProfileUpdateReceipt | WorkoutSessionReceipt | null, claimId: string,
): Promise<boolean> {
  return db.transaction("rw", [db.sync_queue, db.workout_logs, db.daily_trackers, db.profiles,
    db.workout_sessions, db.workout_session_operations, db.sync_meta] as any, async () => {
    const current = await db.sync_queue.get(item.id!);
    if (!current || current.status !== "in_flight" || current.claim_id !== claimId) return false;
    await transitionOutboxRecord(item.id!, "synced", {
      synced_at: new Date().toISOString(), claim_id: undefined,
      claim_expires_at: undefined, next_retry_at: undefined, last_error_classification: undefined,
      last_error_details: undefined,
    });
    if (item.kind === "profile_command") {
      const receipt = remote as ProfileUpdateReceipt;
      const resultingRevision = receipt.resultingRevision;
      const profile = await db.profiles.get(item.owner_user_id!);
      if (resultingRevision !== null && profile?.profile?.user_id === item.owner_user_id
        && (profile.canonical_revision == null || profile.canonical_revision <= resultingRevision)) {
        await db.profiles.update(item.owner_user_id!, {
          canonical_revision: receipt.resultingRevision,
          canonical_display_name: true,
        });
      }
      const statusKey = diagnosticsKey(item.owner_user_id!);
      const meta = await db.sync_meta.get(statusKey);
      await db.sync_meta.put({ ...meta, key: statusKey, last_success_at: receipt.processedAt,
        last_error_classification: undefined });
      return true;
    }
    if (item.kind === "workout_session_operation") {
      const receipt = remote as WorkoutSessionReceipt;
      if (!receipt || receipt.sessionId !== item.record_id) throw new Error("Workout receipt identity mismatch.");
      const operation = await db.workout_session_operations.get(item.client_mutation_id);
      if (operation && operation.ownerUserId === item.owner_user_id) {
        await db.workout_session_operations.update(operation.id, { sync_state: "synced" });
      }
      const local = await db.workout_sessions.get(item.record_id);
      if (local && local.owner_user_id === item.owner_user_id) {
        const remaining = await db.sync_queue.where("record_id").equals(item.record_id)
          .filter((entry) => entry.id !== item.id && entry.owner_user_id === item.owner_user_id
            && entry.kind === "workout_session_operation" && activeStatus(entry.status)).count();
        await db.workout_sessions.put({
          ...local,
          // Keep optimistic local state while later operations are pending. Once
          // the queue drains, replace it with the server's canonical materialized
          // state so a lost response/retry cannot leave a divergent revision.
          state: remaining ? local.state : receipt.state,
          status: remaining ? local.status : receipt.state.status,
          remote_revision: receipt.resultingRevision,
          sync_state: remaining ? "pending" : "synced",
          updated_at: remaining ? local.updated_at : receipt.state.updatedAt,
          conflict: undefined,
        });
      }
      const statusKey = diagnosticsKey(item.owner_user_id!);
      const meta = await db.sync_meta.get(statusKey);
      await db.sync_meta.put({ ...meta, key: statusKey, last_success_at: new Date().toISOString(),
        last_error_classification: undefined });
      return true;
    }
    if (item.table === "workout_logs") {
      await db.workout_logs.update(item.record_id, { sync_state: "synced", synced_at: new Date().toISOString() });
    } else {
      const local = await db.daily_trackers.get(item.record_id);
      if (local) {
        const remaining = await db.sync_queue.where("record_id").equals(item.record_id)
          .filter((entry) => entry.owner_user_id === item.owner_user_id && activeStatus(entry.status)).sortBy("id");
        if (remote && "water_ml" in remote && [remote.water_ml, remote.creatine_g, remote.protein_g, remote.calories]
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
      }
    }
    const statusKey = diagnosticsKey(item.owner_user_id!);
    const meta = await db.sync_meta.get(statusKey);
    await db.sync_meta.put({ ...meta, key: statusKey, last_success_at: new Date().toISOString(),
      last_error_classification: undefined });
    return true;
  });
}

async function flushOwnedQueue(): Promise<SyncSummary> {
  if (!online()) return summary("offline");
  const expectedOwner = offlineOwnerId;
  if (!expectedOwner) return { synced: 0, failed: 0, pending: 0 };
  const initialRows = await db.sync_queue.where("owner_user_id").equals(expectedOwner).toArray();
  if (!initialRows.some(row => activeStatus(row.status))) return { synced: 0, failed: 0, pending: 0 };
  let client: ReturnType<typeof createClient>;
  try { client = createClient(); } catch { return summary("configuration_required"); }
  const generation = authGeneration;
  let userId: string;
  try {
    const { data, error } = await client.auth.getUser();
    if (error || !data.user) return { ...(await summary("sign_in_required")), pending: initialRows.filter(row => activeStatus(row.status)).length };
    userId = data.user.id;
  } catch { return { ...(await summary("sign_in_required")), pending: initialRows.filter(row => activeStatus(row.status)).length }; }
  if (userId !== expectedOwner || generation !== authGeneration) {
    return { synced: 0, failed: 0, pending: initialRows.filter(row => activeStatus(row.status)).length, reason: "sign_in_required" };
  }

  const leaseOwner = crypto.randomUUID();
  const acquired = await acquireSyncLease(leaseOwner);
  if (!acquired) return { synced: 0, failed: 0, pending: initialRows.filter(row => activeStatus(row.status)).length, reason: "busy" };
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
  let conflicts = 0;
  const ensureOwnership = async () => {
    const lease = await db.sync_meta.get(leaseKey);
    if (!online() || generation !== authGeneration || offlineOwnerId !== userId
      || lease?.owner !== leaseOwner || (lease.expires_at ?? 0) <= Date.now()) {
      throw new SyncOwnershipChanged("The account or sync lease changed.");
    }
  };
  try {
    const staleClaims = await db.sync_queue.where("owner_user_id").equals(userId).filter(item =>
      item.status === "in_flight" && (item.claim_expires_at ?? 0) <= Date.now()).toArray();
    for (const stale of staleClaims) await transitionOutboxRecord(stale.id!, "retry_wait", {
      next_retry_at: 0, claim_id: undefined, claim_expires_at: undefined,
    });
    while (online() && generation === authGeneration && offlineOwnerId === userId && !leaseLost) {
      const lease = await db.sync_meta.get(leaseKey);
      if (lease?.owner !== leaseOwner || (lease.expires_at ?? 0) <= Date.now()) break;
      const rows = (await db.sync_queue.where("owner_user_id").equals(userId).toArray()).sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
      const item = nextEligible(rows);
      if (!item || item.id === undefined) break;
      const claimId = crypto.randomUUID();
      const claimTime = Date.now();
      const claimed = await db.transaction("rw", db.sync_queue, async () => {
        const latestRows = (await db.sync_queue.where("owner_user_id").equals(userId).toArray()).sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
        const latest = latestRows.find(row => row.id === item.id);
        if (!latest || (latest.status !== "pending" && latest.status !== "retry_wait")
          || (latest.next_retry_at ?? 0) > claimTime || hasUnresolvedPredecessor(latest, latestRows)) return false;
        await transitionOutboxRecord(latest.id!, "in_flight", {
          claim_id: claimId, claim_expires_at: claimTime + leaseLifetime,
        });
        Object.assign(item, latest, { status: "in_flight", claim_id: claimId, claim_expires_at: claimTime + leaseLifetime });
        return true;
      });
      if (!claimed) continue;
      try {
        await ensureOwnership();
        const remote = await writeMutation(client, item, ensureOwnership);
        await ensureOwnership();
        if (!(await acknowledge(item, remote, claimId))) break;
        notifySyncState();
        synced += 1;
      } catch (cause) {
        if (cause instanceof SyncOwnershipChanged) {
          const current = await db.sync_queue.get(item.id);
          if (current?.claim_id === claimId) await transitionOutboxRecord(item.id, "retry_wait", {
            next_retry_at: 0, claim_id: undefined, claim_expires_at: undefined,
          });
          break;
        }
        const delivery = cause instanceof SyncDeliveryError
          ? cause
          : new SyncDeliveryError("network", "network_error");
        const attempts = item.attempts + (delivery.classification === "authentication" ? 0 : 1);
        const terminal = delivery.classification === "validation" || delivery.classification === "invalid_response";
        const status: SyncQueueRecord["status"] = delivery.classification === "conflict" ? "conflict"
          : terminal ? "permanent_failure" : "retry_wait";
        if (delivery.classification === "conflict") conflicts += 1;
        failed += 1;
        const nextRetry = status === "retry_wait"
          ? Date.now() + (delivery.classification === "authentication" ? 60_000 : retryDelayMilliseconds(attempts, Math.random(), delivery.retryAfterMs))
          : undefined;
        await db.transaction("rw", db.sync_queue, db.sync_meta, db.workout_sessions, db.workout_session_operations, async () => {
          await transitionOutboxRecord(item.id!, status, {
            attempts,
            next_retry_at: nextRetry,
            claim_id: undefined,
            claim_expires_at: undefined,
            last_error: delivery.message,
            last_error_classification: delivery.classification,
            last_error_details: delivery.details,
            receipt_id: delivery.receipt?.receiptId,
            resulting_revision: delivery.receipt?.resultingRevision ?? undefined,
          });
          if (item.kind === "workout_session_operation") {
            await db.workout_session_operations.update(item.client_mutation_id, {
              sync_state: status === "conflict" ? "conflict" : "permanent_failure",
            });
            if (status === "conflict") {
              const current = await db.workout_sessions.get(item.record_id);
              const remoteState = delivery.details?.remoteState;
              if (current && remoteState && typeof remoteState === "object") {
                await db.workout_sessions.put({
                  ...current,
                  sync_state: "conflict",
                  remote_revision: Number(delivery.details?.currentRevision ?? current.remote_revision ?? current.state.revision),
                  conflict: {
                    operation_id: item.client_mutation_id,
                    current_revision: Number(delivery.details?.currentRevision ?? current.remote_revision ?? current.state.revision),
                    remote_state: remoteState as StoredWorkoutSessionRecord["state"],
                  },
                });
              }
            }
          }
          const statusKey = diagnosticsKey(userId);
          const meta = await db.sync_meta.get(statusKey);
          await db.sync_meta.put({ ...meta, key: statusKey, last_error_classification: delivery.classification });
        });
        notifySyncState();
      }
    }
    const finalRows = await db.sync_queue.where("owner_user_id").equals(userId).toArray();
    return { synced, failed, conflicts, pending: finalRows.filter(row => activeStatus(row.status)).length };
  } finally {
    window.clearInterval(heartbeat);
    await db.transaction("rw", db.sync_meta, async () => {
      const lease = await db.sync_meta.get(leaseKey);
      if (lease?.owner === leaseOwner) await db.sync_meta.put({ ...lease, owner: undefined, expires_at: undefined });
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

/** Kicks the existing ref-counted worker after a successful local transaction. */
export function scheduleSyncAttempt(): void {
  kickSync?.();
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
        void syncPendingMutations().then(async (result) => {
          running = false;
          if (rerunRequested) { run(); return; }
          if (!disposed && result.pending && result.reason !== "sign_in_required" && result.reason !== "configuration_required") {
            const ownerId = offlineOwnerId;
            if (!ownerId) return;
            const next = await wakeTime(ownerId);
            if (next !== null) {
              const delay = Math.max(0, Math.min(24 * 60 * 60 * 1000, next - Date.now()));
              timer = window.setTimeout(() => { timer = undefined; run(); }, delay);
            }
          }
        }).catch(() => {
          running = false;
          if (!disposed) timer = window.setTimeout(() => { timer = undefined; run(); }, 30_000);
        });
      }, 0);
    };
    kickSync = run;
    window.addEventListener("online", run);
    window.addEventListener("focus", run);
    document.addEventListener("visibilitychange", run);
    let unsubscribe: (() => void) | undefined;
    try {
      const client = createClient();
      const { data: { subscription } } = client.auth.onAuthStateChange((_event, session) => {
        if (disposed) return;
        setOfflineOwner(session?.user.id ?? null);
        // Supabase auth callbacks must finish before calling another auth method.
        void (session ? wakeAuthenticationRetries(session.user.id) : Promise.resolve()).finally(run);
      });
      unsubscribe = () => subscription.unsubscribe();
    } catch { /* Guest logging works without Supabase configuration. */ }
    run();
    stopListening = () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener("online", run);
      window.removeEventListener("focus", run);
      document.removeEventListener("visibilitychange", run);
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
