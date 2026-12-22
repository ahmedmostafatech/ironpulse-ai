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
import {
  workoutSessionOperationSchema, workoutOperationAcceptedResultSchema, workoutSessionStateSchema, equalWorkoutJson,
  workoutStateMatchesSnapshot,
  type WorkoutSessionOperation, type WorkoutSessionOperationRecord,
} from "@/domains/workout-session";
import {
  nutritionOperationSchema, nutritionOperationAcceptedResultSchema, nutritionConflictResultSchema,
  normalizeNutritionDocument, equalNutritionJson,
  type NutritionOperation, type NutritionState,
} from "@/domains/nutrition";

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
  ownerUserId: string;
  revisionBefore: number | null;
  processedAt: string;
  state: StoredWorkoutSessionRecord["state"];
  operation: WorkoutSessionOperation;
  event: WorkoutSessionOperationRecord;
  legacy?: true;
}

interface NutritionDeliveryReceipt {
  receiptId: string; operationId: string; entityId: string; entityType: NutritionState["entity_type"];
  ownerUserId: string; revisionBefore: number | null; resultingRevision: number; processedAt: string;
  state: NutritionState; operation: NutritionOperation;
}

class SyncOwnershipChanged extends Error {}
type SyncErrorClass = NonNullable<SyncQueueRecord["last_error_classification"]>;
type SyncReceipt = ProfileUpdateReceipt | WorkoutSessionReceipt | NutritionDeliveryReceipt;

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

/** Captured by async recovery work so an A -> B -> A switch still invalidates it. */
export function getOfflineAuthGeneration(): number {
  return authGeneration;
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
    && (activeStatus(previous.status) || !previous.resolved_at && (previous.status === "conflict" || previous.status === "permanent_failure")));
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
  item: SyncQueueRecord,
  ensureOwnership: () => Promise<void>,
): Promise<WorkoutSessionReceipt> {
  // Old persisted outbox commands may still carry the Phase 4 projection. It is
  // never sent as authority and has no place in the hardened operation schema.
  const { materializedState: _legacyState, ...envelope } = item.payload;
  const parsedOperation = workoutSessionOperationSchema.safeParse(envelope);
  if (!parsedOperation.success) throw new SyncDeliveryError("validation", "invalid_workout_operation");
  const operation = parsedOperation.data;
  if (item.owner_user_id === null
    || operation.operationId !== item.client_mutation_id || operation.sessionId !== item.record_id
    || operation.ownerUserId !== item.owner_user_id) {
    throw new SyncDeliveryError("validation", "workout_operation_identity_mismatch");
  }
  await ensureOwnership();
  let response: Response;
  try {
    response = await fetch("/api/commands/workout", {
      method: "POST", credentials: "same-origin", cache: "no-store",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(operation), signal: AbortSignal.timeout(15_000),
    });
  } catch { throw new SyncDeliveryError("network", "network_error"); }
  if (response.status === 401) throw new SyncDeliveryError("authentication", "authentication_required");
  if (response.status === 408) throw new SyncDeliveryError("network", "request_timeout");
  if (response.status === 429 || response.status >= 500) throw new SyncDeliveryError("server", "server_error", retryAfterMilliseconds(response.headers.get("retry-after")));
  let result: unknown;
  try { result = await response.json(); }
  catch { throw new SyncDeliveryError("invalid_response", "malformed_workout_receipt"); }
  if (!result || typeof result !== "object") throw new SyncDeliveryError("invalid_response", "malformed_workout_receipt");
  const value = result as Record<string, unknown>;
  if (value.ok === false) {
    const errorValue = value.error as Record<string, unknown> | undefined;
    const code = typeof errorValue?.code === "string" ? errorValue.code : "workout_operation_rejected";
    if (code === "unauthenticated" || code === "unauthorized") throw new SyncDeliveryError("authentication", code);
    if (code === "conflict" || code === "revision_conflict") {
      const state = workoutSessionStateSchema.safeParse(value.state);
      if (!state.success || state.data.sessionId !== item.record_id || state.data.revision !== value.currentRevision) {
        throw new SyncDeliveryError("invalid_response", "invalid_workout_conflict");
      }
      throw new SyncDeliveryError("conflict", code, undefined, undefined,
        { remoteState: state.data, currentRevision: value.currentRevision });
    }
    throw new SyncDeliveryError("validation", code);
  }
  const accepted = workoutOperationAcceptedResultSchema.safeParse(value);
  if (!accepted.success && response.ok && Object.prototype.hasOwnProperty.call(item.payload, "materializedState")
    && value.ok === true && value.protocolVersion === undefined) {
    const legacyReceipt = value.receipt as Record<string, unknown> | undefined;
    const legacyState = workoutSessionStateSchema.safeParse(value.state);
    const local = await db.workout_sessions.get(item.record_id);
    const nextRevision = operation.expectedRevision === null ? 1 : operation.expectedRevision + 1;
    if (legacyReceipt && legacyState.success && local && local.owner_user_id === item.owner_user_id
      && legacyReceipt.receiptId === operation.operationId && legacyReceipt.operationId === operation.operationId
      && legacyReceipt.sessionId === operation.sessionId && legacyReceipt.resultingRevision === nextRevision
      && legacyState.data.sessionId === operation.sessionId && legacyState.data.revision === nextRevision
      && typeof legacyReceipt.processedAt === "string" && Number.isFinite(Date.parse(legacyReceipt.processedAt))
      && workoutStateMatchesSnapshot(legacyState.data, local.snapshot)) {
      return {
        receiptId: operation.operationId, operationId: operation.operationId, sessionId: operation.sessionId,
        ownerUserId: item.owner_user_id, revisionBefore: operation.expectedRevision, resultingRevision: nextRevision,
        processedAt: legacyReceipt.processedAt, state: legacyState.data, operation, legacy: true,
        event: { id: operation.operationId, sessionId: operation.sessionId, ownerUserId: item.owner_user_id,
          operation, effectKey: null, inverse: null, status: "synced", undoneBy: null },
      };
    }
  }
  if (!response.ok || !accepted.success || !equalWorkoutJson(accepted.data.operation, operation)
    || accepted.data.receipt.ownerUserId !== item.owner_user_id) {
    throw new SyncDeliveryError("invalid_response", "workout_receipt_mismatch");
  }
  const localSession = await db.workout_sessions.get(item.record_id);
  if (!localSession || localSession.owner_user_id !== item.owner_user_id
    || !workoutStateMatchesSnapshot(accepted.data.state, localSession.snapshot)) {
    throw new SyncDeliveryError("invalid_response", "workout_state_identity_mismatch");
  }
  return {
    ...accepted.data.receipt, state: accepted.data.state, operation: accepted.data.operation, event: accepted.data.event,
  };
}

async function deliverNutritionCommand(item: SyncQueueRecord, ensureOwnership: () => Promise<void>): Promise<NutritionDeliveryReceipt> {
  const checked = nutritionOperationSchema.safeParse(item.payload);
  if (!checked.success) throw new SyncDeliveryError("validation", "invalid_nutrition_operation");
  const operation = checked.data;
  if (!item.owner_user_id || operation.ownerUserId !== item.owner_user_id
    || operation.operationId !== item.client_mutation_id || operation.entityId !== item.record_id) {
    throw new SyncDeliveryError("validation", "nutrition_operation_identity_mismatch");
  }
  await ensureOwnership();
  let response: Response;
  try {
    response = await fetch("/api/commands/nutrition", {
      method: "POST", credentials: "same-origin", cache: "no-store",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(operation), signal: AbortSignal.timeout(15_000),
    });
  } catch { throw new SyncDeliveryError("network", "network_error"); }
  if (response.status === 401) throw new SyncDeliveryError("authentication", "authentication_required");
  if (response.status === 408) throw new SyncDeliveryError("network", "request_timeout");
  if (response.status === 429 || response.status >= 500) throw new SyncDeliveryError("server", "server_error", retryAfterMilliseconds(response.headers.get("retry-after")));
  let result: unknown;
  try { result = await response.json(); } catch { throw new SyncDeliveryError("invalid_response", "malformed_nutrition_receipt"); }
  const errorCode = result && typeof result === "object" && "ok" in result && result.ok === false
    && "error" in result && result.error && typeof result.error === "object" && "code" in result.error
    && typeof result.error.code === "string" ? result.error.code : null;
  if ((response.status === 401 || response.status === 403) && (errorCode === "unauthenticated" || errorCode === "unauthorized")) {
    throw new SyncDeliveryError("authentication", errorCode);
  }
  if (!response.ok && errorCode && ["invalid_input", "ownership", "historical_snapshot", "invalid_conversion", "overflow", "entity_not_found", "idempotency_key_reuse"].includes(errorCode)) {
    throw new SyncDeliveryError("validation", errorCode);
  }
  if (response.status === 409) {
    const conflict = nutritionConflictResultSchema.safeParse(result);
    if (!conflict.success || conflict.data.state && (conflict.data.state.owner_user_id !== item.owner_user_id
      || conflict.data.state.id !== item.record_id || conflict.data.state.entity_type !== operation.entityType)) {
      throw new SyncDeliveryError("invalid_response", "invalid_nutrition_conflict");
    }
    const remote = conflict.data.state;
    try {
      if (remote && !equalNutritionJson(normalizeNutritionDocument(remote.document), remote.document)) throw new Error();
    } catch { throw new SyncDeliveryError("invalid_response", "invalid_nutrition_conflict_facts"); }
    throw new SyncDeliveryError("conflict", "revision_conflict", undefined, undefined,
      { remoteState: remote, currentRevision: conflict.data.currentRevision });
  }
  const accepted = nutritionOperationAcceptedResultSchema.safeParse(result);
  if (!response.ok || !accepted.success || !equalNutritionJson(accepted.data.operation, operation)
    || accepted.data.receipt.receiptId !== operation.operationId) {
    // Explicit input rejections are permanent; every success still needs a
    // strictly matching authoritative operation, state and receipt.
    throw new SyncDeliveryError("invalid_response", "nutrition_receipt_mismatch");
  }
  try {
    if (!equalNutritionJson(accepted.data.state.document, normalizeNutritionDocument(operation.payload.document))
      || accepted.data.state.updated_at !== operation.createdAt) throw new Error();
  } catch { throw new SyncDeliveryError("invalid_response", "nutrition_receipt_facts_mismatch"); }
  return { ...accepted.data.receipt, state: accepted.data.state, operation };
}

async function writeMutation(
  client: ReturnType<typeof createClient>, item: SyncQueueRecord, ensureOwnership: () => Promise<void>,
): Promise<ServerTracker | ProfileUpdateReceipt | WorkoutSessionReceipt | NutritionDeliveryReceipt | null> {
  if (item.kind === "profile_command") return deliverProfileCommand(item, ensureOwnership);
  if (item.kind === "workout_session_operation") return deliverWorkoutSessionOperation(item, ensureOwnership);
  if (item.kind === "nutrition_command") return deliverNutritionCommand(item, ensureOwnership);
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
  item: SyncQueueRecord, remote: ServerTracker | ProfileUpdateReceipt | WorkoutSessionReceipt | NutritionDeliveryReceipt | null,
  claimId: string, generation: number, leaseOwner: string,
): Promise<boolean> {
  return db.transaction("rw", [db.sync_queue, db.workout_logs, db.daily_trackers, db.profiles,
    db.workout_sessions, db.workout_session_operations, db.nutrition_records, db.sync_meta] as any, async () => {
    const current = await db.sync_queue.get(item.id!);
    if (!current || current.status !== "in_flight" || current.claim_id !== claimId
      || current.owner_user_id !== offlineOwnerId || generation !== authGeneration) return false;
    if (item.kind === "nutrition_command") {
      const lease = await db.sync_meta.get(leaseKey);
      if (lease?.owner !== leaseOwner || (lease.expires_at ?? 0) <= Date.now()
        || (current.claim_expires_at ?? 0) <= Date.now() || current.client_mutation_id !== item.client_mutation_id
        || current.record_id !== item.record_id || current.kind !== item.kind || current.table !== item.table
        || current.operation !== item.operation || !equalNutritionJson(current.payload, item.payload)) return false;
    }
    await transitionOutboxRecord(item.id!, "synced", {
      synced_at: new Date().toISOString(), claim_id: undefined,
      claim_expires_at: undefined, next_retry_at: undefined, last_error_classification: undefined,
      last_error_details: undefined,
      receipt_id: remote && "receiptId" in remote ? remote.receiptId : undefined,
      resulting_revision: remote && "resultingRevision" in remote ? remote.resultingRevision ?? undefined : undefined,
    });
    if (item.kind === "nutrition_command") {
      const receipt = remote as NutritionDeliveryReceipt;
      const local = await db.nutrition_records.get(item.record_id);
      if (!receipt || !local || local.owner_user_id !== item.owner_user_id
        || local.entity_type !== receipt.entityType || local.revision < receipt.resultingRevision) {
        throw new SyncDeliveryError("invalid_response", "nutrition_local_identity_mismatch");
      }
      const remaining = await db.sync_queue.where("record_id").equals(item.record_id)
        .filter(row => row.id !== item.id && row.owner_user_id === item.owner_user_id
          && row.kind === "nutrition_command" && activeStatus(row.status)).count();
      const keepOptimistic = remaining > 0 || local.revision > receipt.resultingRevision;
      await db.nutrition_records.put({ ...(keepOptimistic ? local : receipt.state),
        remote_revision: Math.max(local.remote_revision ?? 0, receipt.resultingRevision),
        sync_state: keepOptimistic ? "pending" : "synced", conflict: undefined });
      const statusKey = diagnosticsKey(item.owner_user_id!);
      const meta = await db.sync_meta.get(statusKey);
      await db.sync_meta.put({ ...meta, key: statusKey, last_success_at: receipt.processedAt, last_error_classification: undefined });
      if (generation !== authGeneration || offlineOwnerId !== item.owner_user_id) throw new SyncOwnershipChanged("The account changed during nutrition acknowledgment.");
      return true;
    }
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
      if (!receipt || receipt.sessionId !== item.record_id || receipt.operationId !== item.client_mutation_id
        || receipt.ownerUserId !== item.owner_user_id) throw new Error("Workout receipt identity mismatch.");
      const operation = await db.workout_session_operations.get(item.client_mutation_id);
      if (operation && operation.ownerUserId === item.owner_user_id) {
        await db.workout_session_operations.put({ ...operation, ...receipt.event, undoneBy: operation.undoneBy ?? receipt.event.undoneBy,
          status: "synced", sync_state: "synced", revision_before: receipt.revisionBefore, revision_after: receipt.resultingRevision,
          receipt_id: receipt.receiptId, accepted_at: receipt.processedAt });
      }
      if (receipt.operation.type === "operation.undo") {
        const target = await db.workout_session_operations.get(receipt.operation.payload.targetOperationId);
        if (target && target.ownerUserId === item.owner_user_id && target.sessionId === item.record_id) {
          await db.workout_session_operations.update(target.id, { undoneBy: receipt.operationId });
        }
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
          state: remaining || local.state.revision > receipt.resultingRevision ? local.state : receipt.state,
          status: remaining || local.state.revision > receipt.resultingRevision ? local.status : receipt.state.status,
          remote_revision: Math.max(local.remote_revision ?? 0, receipt.resultingRevision),
          sync_state: remaining ? "pending" : "synced",
          updated_at: remaining || local.state.revision > receipt.resultingRevision ? local.updated_at : receipt.state.updatedAt,
          history_complete: receipt.legacy ? false : local.history_complete,
          history_start_revision: receipt.legacy ? Math.max(local.history_start_revision ?? 0, receipt.resultingRevision) : local.history_start_revision,
          history_revision: receipt.legacy ? undefined : local.history_complete && local.history_revision === (receipt.revisionBefore ?? 0)
            ? receipt.resultingRevision : local.history_revision,
          conflict: undefined,
        });
      }
      const statusKey = diagnosticsKey(item.owner_user_id!);
      const meta = await db.sync_meta.get(statusKey);
      await db.sync_meta.put({ ...meta, key: statusKey, last_success_at: new Date().toISOString(),
        last_error_classification: undefined });
      if (generation !== authGeneration || offlineOwnerId !== item.owner_user_id) throw new SyncOwnershipChanged("The account changed during acknowledgment.");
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
        if (!(await acknowledge(item, remote, claimId, generation, leaseOwner))) break;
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
        await db.transaction("rw", [db.sync_queue, db.sync_meta, db.workout_sessions, db.workout_session_operations, db.nutrition_records], async () => {
          const claimed = await db.sync_queue.get(item.id!);
          if (!claimed || claimed.status !== "in_flight" || claimed.claim_id !== claimId
            || generation !== authGeneration || offlineOwnerId !== userId) return;
          if (item.kind === "nutrition_command") {
            const failureLease = await db.sync_meta.get(leaseKey);
            if (failureLease?.owner !== leaseOwner || (failureLease.expires_at ?? 0) <= Date.now()
              || (claimed.claim_expires_at ?? 0) <= Date.now() || claimed.owner_user_id !== item.owner_user_id
              || claimed.client_mutation_id !== item.client_mutation_id || claimed.record_id !== item.record_id
              || claimed.kind !== item.kind || claimed.table !== item.table || claimed.operation !== item.operation
              || !equalNutritionJson(claimed.payload, item.payload)) return;
          }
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
          if (item.kind === "nutrition_command" && (status === "conflict" || status === "permanent_failure")) {
            const local = await db.nutrition_records.get(item.record_id);
            if (local && local.owner_user_id === item.owner_user_id) await db.nutrition_records.put({
              ...local, sync_state: "conflict",
              conflict: { operation_id: item.client_mutation_id,
                current_revision: typeof delivery.details?.currentRevision === "number" ? delivery.details.currentRevision : null,
                remote_state: (delivery.details?.remoteState as NutritionState | null | undefined) ?? null },
            });
          }
          if (item.kind === "workout_session_operation") {
            if (status === "conflict" || status === "permanent_failure") {
              await db.workout_session_operations.update(item.client_mutation_id, { status, sync_state: status });
            }
            if (status === "conflict") {
              const current = await db.workout_sessions.get(item.record_id);
              const remoteState = delivery.details?.remoteState;
              if (current && remoteState && typeof remoteState === "object") {
                await db.workout_sessions.put({
                  ...current,
                  sync_state: "conflict",
                  remote_revision: Math.max(current.remote_revision ?? 0, Number(delivery.details?.currentRevision ?? current.state.revision)),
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
    })().finally(() => { syncInFlight = null; notifySyncState(); });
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
