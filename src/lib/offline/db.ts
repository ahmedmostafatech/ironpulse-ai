import Dexie, { type Table } from "dexie";
import bundledExercises from "@/data/exercises-index.json";
import type { ProfileRecord, ReadinessRecord } from "@/lib/app/types";
import type { WorkoutPrescriptionSnapshot, WorkoutSessionOperationRecord, WorkoutSessionState } from "@/domains/workout-session";
import type { NutritionDocument, NutritionState } from "@/domains/nutrition";

export type ExerciseDifficulty = "beginner" | "intermediate" | "advanced";
export type SyncState = "local_only" | "pending" | "synced";

export interface ExerciseRecord {
  id: string;
  slug: string;
  server_id?: string;
  name_en: string;
  name_ar: string;
  target_muscles: string[];
  instructions_en?: string;
  instructions_ar?: string;
  contraindications: string[];
  equipment: string[];
  difficulty: ExerciseDifficulty;
  is_active: boolean;
  source: "seed" | "remote";
  primary_muscle?: string;
  secondary_muscles?: string[];
  primary_muscle_ar?: string;
  secondary_muscles_ar?: string[];
  equipment_ar?: string[];
  safe_alternatives?: string[];
  image_urls?: string[];
  source_id?: string;
  category?: string;
  movement_pattern?: string;
  catalog_version?: string;
}

interface CatalogMetaRecord {
  key: string;
  version: string;
  exercise_count: number;
  seeded_at: string;
}

export interface WorkoutPlanRecord {
  id: string;
  owner_user_id: string | null;
  title: string;
  goal?: string;
  plan: Record<string, unknown>;
  status: "draft" | "active" | "archived";
  created_at: string;
  updated_at: string;
}

export interface WorkoutLogRecord {
  id: string;
  owner_user_id: string | null;
  workout_plan_id?: string | null;
  exercise_id?: string | null;
  exercise_slug?: string | null;
  exercise_name_en: string;
  exercise_name_ar?: string | null;
  set_number: number;
  weight_kg: number;
  reps: number;
  rpe?: number | null;
  performed_at: string;
  notes?: string | null;
  sync_state: SyncState;
  synced_at?: string;
  client_mutation_id?: string;
  is_deleted?: boolean;
}

export interface StoredWorkoutSessionRecord {
  id: string;
  owner_user_id: string;
  source_plan_id: string | null;
  status: WorkoutSessionState["status"];
  started_at: string;
  snapshot: WorkoutPrescriptionSnapshot;
  state: WorkoutSessionState;
  remote_revision: number | null;
  sync_state: "local_only" | "pending" | "synced" | "conflict";
  created_at: string;
  updated_at: string;
  /** Complete accepted suffix (history_start_revision, history_revision].
   * A nonzero start explicitly identifies a legacy prefix without inverses. */
  history_complete?: boolean;
  history_start_revision?: number;
  history_revision?: number;
  /** Transport-only history, atomically split into the operation store on import. */
  operation_history?: StoredWorkoutSessionOperationRecord[];
  conflict?: {
    operation_id: string;
    current_revision: number;
    remote_state: WorkoutSessionState;
  };
}

export interface StoredWorkoutSessionOperationRecord extends WorkoutSessionOperationRecord {
  operation_type: string;
  created_at: string;
  sync_state: "pending" | "synced" | "conflict" | "permanent_failure";
  revision_before?: number | null;
  revision_after?: number;
  receipt_id?: string;
  accepted_at?: string;
}

export interface DailyTrackerRecord {
  id: string;
  owner_user_id: string | null;
  tracked_on: string;
  water_ml: number;
  creatine_g: number;
  creatine_taken?: boolean;
  protein_g: number;
  calories: number;
  sync_state: SyncState;
  synced_at?: string;
  client_mutation_id?: string;
}

export interface SavedRagAnswerRecord {
  id: string;
  owner_user_id: string | null;
  question: string;
  answer: string;
  citations: Array<{ id: string; title: string; source?: string; source_url?: string | null }>;
  created_at: string;
  language?: "en" | "ar";
  grounded?: boolean;
}

export interface CoachMessageRecord {
  id: string;
  user_id: string;
  role: "user" | "assistant";
  content: string;
  citations: SavedRagAnswerRecord["citations"];
  created_at: string;
  sync_state: SyncState;
}

export interface StoredNutritionRecord extends NutritionState {
  remote_revision: number | null;
  sync_state: "pending" | "synced" | "conflict";
  conflict?: {
    operation_id: string;
    current_revision: number | null;
    remote_state: NutritionState | null;
  };
}

export type SyncMutationKind = "workout_log" | "daily_tracker" | "profile_command" | "workout_session_operation" | "nutrition_command";

export interface SyncQueueRecord {
  id?: number;
  kind: SyncMutationKind;
  record_id: string;
  owner_user_id: string | null;
  payload: Record<string, unknown>;
  created_at: string;
  attempts: number;
  last_error?: string;
  table: "workout_logs" | "daily_trackers" | "profiles" | "workout_sessions" | "nutrition_records";
  operation: "insert" | "update" | "delete" | "command";
  client_mutation_id: string;
  status: "pending" | "in_flight" | "synced" | "retry_wait" | "conflict" | "permanent_failure" | "cancelled";
  next_retry_at?: number;
  claim_id?: string;
  claim_expires_at?: number;
  command_type?: "profile.update-display-name";
  receipt_id?: string;
  resulting_revision?: number;
  /** Explicit conflict resolution preserves the original command and losing data. */
  resolved_at?: string;
  resolution?: "remote_accepted";
  recovery_document?: NutritionDocument;
  last_error_classification?: "network" | "server" | "validation" | "authentication" | "conflict" | "invalid_response" | "persistence";
  last_error_details?: Record<string, unknown>;
  synced_at?: string;
}

export interface SyncLeaseRecord {
  key: string;
  owner?: string;
  expires_at?: number;
  last_success_at?: string;
  last_error_classification?: string;
}

class IronPulseDatabase extends Dexie {
  exercises!: Table<ExerciseRecord, string>;
  workout_plans!: Table<WorkoutPlanRecord, string>;
  active_plan!: Table<WorkoutPlanRecord, string>;
  workout_logs!: Table<WorkoutLogRecord, string>;
  daily_trackers!: Table<DailyTrackerRecord, string>;
  sync_queue!: Table<SyncQueueRecord, number>;
  saved_rag_answers!: Table<SavedRagAnswerRecord, string>;
  coach_messages!: Table<CoachMessageRecord, [string, string]>;
  coach_resets!: Table<{ user_id: string; through: string }, string>;
  sync_meta!: Table<SyncLeaseRecord, string>;
  catalog_meta!: Table<CatalogMetaRecord, string>;
  profiles!: Table<ProfileRecord, string>;
  readiness!: Table<ReadinessRecord, string>;
  workout_sessions!: Table<StoredWorkoutSessionRecord, string>;
  workout_session_operations!: Table<StoredWorkoutSessionOperationRecord, string>;
  nutrition_records!: Table<StoredNutritionRecord, string>;

  constructor() {
    super("IronPulseAI");
    this.version(1).stores({
      exercises: "id, &slug, server_id, name_en, name_ar, *target_muscles, source",
      workout_plans: "id, owner_user_id, status, updated_at",
      workout_logs: "id, owner_user_id, sync_state, performed_at, workout_plan_id, exercise_slug",
      daily_trackers: "id, owner_user_id, tracked_on, sync_state",
      sync_queue: "++id, kind, record_id, owner_user_id, created_at, [owner_user_id+created_at]",
    });
    this.version(2).stores({
      // Keep workout_plans so upgrades never discard plans cached by version 1.
      active_plan: "id, owner_user_id, status, updated_at",
      saved_rag_answers: "id, owner_user_id, created_at",
      workout_logs: "id, owner_user_id, sync_state, performed_at, workout_plan_id, exercise_slug, client_mutation_id",
      daily_trackers: "id, owner_user_id, tracked_on, sync_state, client_mutation_id",
      sync_queue: "++id, kind, table, record_id, owner_user_id, created_at, status, &client_mutation_id, [owner_user_id+created_at]",
      sync_meta: "key",
    }).upgrade(async (transaction) => {
      const plans = await transaction.table("workout_plans").toArray();
      if (plans.length) await transaction.table("active_plan").bulkPut(plans);
      await transaction.table("daily_trackers").toCollection().modify((record: DailyTrackerRecord) => {
        record.creatine_taken = record.creatine_g > 0;
      });
      await transaction.table("sync_queue").toCollection().modify((record: SyncQueueRecord) => {
        record.table = record.kind === "workout_log" ? "workout_logs" : "daily_trackers";
        record.operation = record.kind === "workout_log" ? "insert" : "update";
        record.client_mutation_id = record.kind === "workout_log"
          ? record.record_id : crypto.randomUUID();
        record.status = record.owner_user_id ? "pending" : "cancelled";
        record.payload.client_mutation_id = record.client_mutation_id;
        // Legacy snapshots are converted once when flushed, using their local baseline.
        if (record.kind === "daily_tracker") record.payload.legacy_snapshot = true;
      });
    });
    this.version(3).stores({
      exercises: "id, &slug, server_id, name_en, name_ar, primary_muscle, *secondary_muscles, *target_muscles, *equipment, difficulty, category, source",
      catalog_meta: "key",
    });
    this.version(4).stores({
      profiles: "id",
      readiness: "id, owner_user_id, tracked_on",
    });
    this.version(5).stores({
      coach_messages: "[user_id+id], user_id, [user_id+created_at], [user_id+sync_state]",
      coach_resets: "user_id",
    }).upgrade(async transaction => {
      // Older answers were device-only. Keep them readable without uploading the archive.
      const saved = transaction.table<SavedRagAnswerRecord, string>("saved_rag_answers");
      const legacy: CoachMessageRecord[] = [];
      for (const answer of await saved.toArray()) {
        const time = Date.parse(answer.created_at);
        if (!answer.owner_user_id || !Number.isFinite(time)) continue;
        const base = { user_id: answer.owner_user_id, sync_state: "local_only" as const };
        legacy.push(
          { ...base, id: `${answer.id}:user`, role: "user", content: answer.question, citations: [], created_at: new Date(time - 1).toISOString() },
          { ...base, id: answer.id, role: "assistant", content: answer.answer, citations: answer.citations, created_at: new Date(time).toISOString() },
        );
      }
      await transaction.table("coach_messages").bulkPut(legacy);
      await saved.bulkDelete(legacy.filter(message => message.role === "assistant").map(message => message.id));
    });
    this.version(6).stores({
      sync_queue: "++id, kind, table, record_id, owner_user_id, created_at, status, &client_mutation_id, command_type, [owner_user_id+created_at], [owner_user_id+status]",
    }).upgrade(async transaction => {
      await transaction.table("sync_queue").toCollection().modify((record: SyncQueueRecord) => {
        const legacyStatus = record.status as string;
        if (legacyStatus === "syncing" || legacyStatus === "failed") {
          record.status = "retry_wait";
          record.next_retry_at = 0;
        } else if (legacyStatus === "blocked") {
          record.status = "cancelled";
        }
        record.claim_id = undefined;
        record.claim_expires_at = undefined;
      });
    });
    this.version(7).stores({
      workout_sessions: "id, owner_user_id, status, source_plan_id, started_at, updated_at, [owner_user_id+status], [owner_user_id+started_at]",
      workout_session_operations: "id, sessionId, ownerUserId, operation_type, created_at, sync_state, [ownerUserId+sessionId+created_at]",
      sync_queue: "++id, kind, table, record_id, owner_user_id, created_at, status, &client_mutation_id, command_type, [owner_user_id+created_at], [owner_user_id+status], [owner_user_id+record_id]",
    }).upgrade(async () => {
      // Existing logs and queue entries are intentionally retained as legacy history.
      // New execution sessions begin through the explicit session-start action.
    });
    // Version 7 originally declared snake_case operation indexes even though
    // domain records use camelCase fields. Re-declare the indexes additively so
    // existing operation records remain queryable after upgrade.
    this.version(8).stores({
      workout_sessions: "id, owner_user_id, status, source_plan_id, started_at, updated_at, [owner_user_id+status], [owner_user_id+started_at]",
      workout_session_operations: "id, sessionId, ownerUserId, operation_type, created_at, sync_state, [ownerUserId+sessionId+created_at]",
      sync_queue: "++id, kind, table, record_id, owner_user_id, created_at, status, &client_mutation_id, command_type, [owner_user_id+created_at], [owner_user_id+status], [owner_user_id+record_id]",
    });
    // Additive: existing workout/profile records and pending commands are kept.
    // Nutrition shares the existing queue, lease and acknowledgment protocol.
    this.version(9).stores({
      nutrition_records: "id, owner_user_id, entity_type, updated_at, sync_state, [owner_user_id+entity_type], [owner_user_id+updated_at]",
    });
  }
}

export const db = new IronPulseDatabase();

type BundledExercise = {
  slug: string;
  name_en: string;
  name_ar: string;
  primary_muscle: string;
  secondary_muscles: string[];
  equipment: string[];
  difficulty: ExerciseDifficulty;
  contraindications: string[];
  safe_alternatives: string[];
  image_urls?: string[];
  primary_muscle_ar?: string;
  secondary_muscles_ar?: string[];
  equipment_ar?: string[];
  source_id?: string;
  category?: string;
  movement_pattern?: string;
};

const catalog = bundledExercises as unknown as BundledExercise[];

// Content-derived revision also refreshes existing installations when captions,
// translation, screening rules or local image paths change without a DB upgrade.
function catalogVersion(): string {
  const content = JSON.stringify(catalog);
  let hash = 2166136261;
  for (let index = 0; index < content.length; index += 1) {
    hash = Math.imul(hash ^ content.charCodeAt(index), 16777619);
  }
  return `free-exercise-db-${catalog.length}-${(hash >>> 0).toString(16)}`;
}

const bundledCatalogVersion = catalogVersion();
let seedInFlight: Promise<number> | null = null;

/** Updates the public search index while retaining local IDs and server UUIDs. */
export async function seedExerciseLibrary(): Promise<number> {
  if (typeof window === "undefined") return 0;
  if (seedInFlight) return seedInFlight;
  seedInFlight = (async () => {
    // This is the public database initializer. An explicit close (for a reset or
    // version change) disables Dexie's automatic opening, so reopen before work.
    await db.open();
    return db.transaction("rw", db.exercises, db.catalog_meta, async () => {
      const previous = await db.catalog_meta.get("exercise-library");
      if (previous?.version === bundledCatalogVersion) return 0;
      const existing = await db.exercises.toArray();
      const bySlug = new Map(existing.map((exercise) => [exercise.slug, exercise]));
      const currentSlugs = new Set(catalog.map((exercise) => exercise.slug));
      const rows = catalog.map((exercise): ExerciseRecord => {
        const old = bySlug.get(exercise.slug);
        const seed: ExerciseRecord = {
          ...exercise,
          id: old?.id ?? exercise.slug,
          server_id: old?.server_id,
          target_muscles: [...new Set([exercise.primary_muscle, ...exercise.secondary_muscles])],
          instructions_en: old?.instructions_en,
          instructions_ar: old?.instructions_ar,
          image_urls: exercise.image_urls ?? [],
          is_active: true,
          source: "seed",
          catalog_version: bundledCatalogVersion,
        };
        // Server-refreshed training metadata wins; bundled local media and missing
        // bilingual fields are added without replacing UUIDs used by workout logs.
        return old?.source === "remote" ? {
          ...seed, ...old,
          primary_muscle: old.primary_muscle ?? seed.primary_muscle,
          secondary_muscles: old.secondary_muscles ?? seed.secondary_muscles,
          primary_muscle_ar: old.primary_muscle_ar ?? seed.primary_muscle_ar,
          secondary_muscles_ar: old.secondary_muscles_ar ?? seed.secondary_muscles_ar,
          equipment_ar: old.equipment_ar ?? seed.equipment_ar,
          safe_alternatives: old.safe_alternatives ?? seed.safe_alternatives,
          image_urls: seed.image_urls,
          catalog_version: bundledCatalogVersion,
        } : seed;
      });
      // Retain legacy references, but omit superseded bundled placeholders from
      // search. Never remove server rows or any workout history during an upgrade.
      for (const old of existing) {
        if (old.source === "seed" && !currentSlugs.has(old.slug)) {
          await db.exercises.update(old.id, { is_active: false });
        }
      }
      await db.exercises.bulkPut(rows);
      await db.catalog_meta.put({
        key: "exercise-library", version: bundledCatalogVersion,
        exercise_count: rows.length, seeded_at: new Date().toISOString(),
      });
      return rows.length;
    });
  })().finally(() => { seedInFlight = null; });
  return seedInFlight;
}
