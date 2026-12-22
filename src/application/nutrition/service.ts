import {
  applyNutritionOperation, equalNutritionJson, normalizeNutritionDocument,
  nutritionOperationSchema, nutritionStateSchema,
  type NutritionDocument, type NutritionEntityType, type NutritionState,
} from "@/domains/nutrition";
import { db, type StoredNutritionRecord } from "@/lib/offline/db";
import { getOfflineAuthGeneration, getOfflineOwner, scheduleSyncAttempt } from "@/lib/offline/sync";
import { createClient } from "@/lib/supabase/browser";
import { instantSchema } from "@/core/contracts";

function requireOwner(ownerUserId: string, generation: number): void {
  if (!ownerUserId || getOfflineOwner() !== ownerUserId || getOfflineAuthGeneration() !== generation) {
    throw new Error("The signed-in nutrition account changed.");
  }
}

function stateOf(record: StoredNutritionRecord): NutritionState {
  const { id, owner_user_id, entity_type, revision, document, updated_at } = record;
  return { id, owner_user_id, entity_type, revision, document, updated_at };
}

/** A caller supplies the optimistic revision it edited; null means create.
 * Local state and immutable operation share the existing outbox transaction. */
export async function persistNutritionDocument(
  ownerUserId: string, entityType: NutritionEntityType, input: NutritionDocument, expectedLocalRevision: number | null,
): Promise<StoredNutritionRecord> {
  const generation = getOfflineAuthGeneration(); requireOwner(ownerUserId, generation);
  const document = normalizeNutritionDocument(input);
  if (document.ownerUserId !== ownerUserId || document.kind !== entityType) throw new Error("Nutrition document ownership or type mismatch.");
  const operationId = crypto.randomUUID();
  const saved = await db.transaction("rw", db.nutrition_records, db.sync_queue, async () => {
    requireOwner(ownerUserId, generation);
    const current = await db.nutrition_records.get(document.id);
    if (current && current.owner_user_id !== ownerUserId) throw new Error("Nutrition record belongs to another account.");
    if ((current?.revision ?? null) !== expectedLocalRevision) throw new Error("This nutrition record changed. Reopen it before saving.");
    const blocked = await db.sync_queue.where("record_id").equals(document.id).filter(row =>
      row.owner_user_id === ownerUserId && row.kind === "nutrition_command" && !row.resolved_at
      && (row.status === "conflict" || row.status === "permanent_failure")).count();
    if (current?.sync_state === "conflict" || blocked) throw new Error("Resolve or export the saved nutrition conflict before editing.");
    if (current && equalNutritionJson(current.document, document)) {
      requireOwner(ownerUserId, generation);
      return current;
    }
    const operation = nutritionOperationSchema.parse({
      schemaVersion: 1, operationId, ownerUserId, entityId: document.id, entityType,
      expectedRevision: current?.revision ?? null, createdAt: document.updatedAt,
      type: "nutrition.put", payload: { document },
    });
    if (new TextEncoder().encode(JSON.stringify(operation)).byteLength > 512 * 1024) {
      throw new Error("This nutrition record exceeds the synchronization size limit. Split it into smaller meals or recipes.");
    }
    const state = applyNutritionOperation(current ? stateOf(current) : null, operation);
    const next: StoredNutritionRecord = { ...state, remote_revision: current?.remote_revision ?? null, sync_state: "pending" };
    await db.nutrition_records.put(next);
    await db.sync_queue.add({
      kind: "nutrition_command", table: "nutrition_records", operation: "command", record_id: state.id,
      owner_user_id: ownerUserId, payload: operation as unknown as Record<string, unknown>,
      client_mutation_id: operationId, created_at: operation.createdAt, attempts: 0, status: "pending",
    });
    requireOwner(ownerUserId, generation);
    return next;
  });
  scheduleSyncAttempt();
  return saved;
}

export async function getNutritionRecord(ownerUserId: string, id: string): Promise<StoredNutritionRecord | undefined> {
  const generation = getOfflineAuthGeneration(); requireOwner(ownerUserId, generation);
  const row = await db.nutrition_records.get(id);
  requireOwner(ownerUserId, generation);
  return row?.owner_user_id === ownerUserId ? row : undefined;
}

export async function listNutritionRecords(ownerUserId: string, entityType?: NutritionEntityType): Promise<StoredNutritionRecord[]> {
  const generation = getOfflineAuthGeneration(); requireOwner(ownerUserId, generation);
  const rows = entityType
    ? await db.nutrition_records.where("[owner_user_id+entity_type]").equals([ownerUserId, entityType]).toArray()
    : await db.nutrition_records.where("owner_user_id").equals(ownerUserId).toArray();
  requireOwner(ownerUserId, generation);
  return rows.sort((left, right) => right.updated_at.localeCompare(left.updated_at) || left.id.localeCompare(right.id));
}

/** Canonical RLS reads never replace unacknowledged or conflicted local data. */
export async function importRemoteNutritionRecord(input: unknown, ownerUserId: string, expectedGeneration = getOfflineAuthGeneration()): Promise<boolean> {
  requireOwner(ownerUserId, expectedGeneration);
  // PostgREST timestamptz commonly spells UTC as +00:00. Canonicalize only
  // this transport column; the strict document schema still checks its instant.
  let value = input;
  if (value && typeof value === "object" && "updated_at" in value) {
    const instant = instantSchema.safeParse(value.updated_at);
    if (!instant.success) return false;
    value = { ...value, updated_at: instant.data };
  }
  const parsed = nutritionStateSchema.safeParse(value);
  if (!parsed.success || parsed.data.owner_user_id !== ownerUserId) return false;
  const state = parsed.data;
  let canonical: NutritionDocument;
  try { canonical = normalizeNutritionDocument(state.document); } catch { return false; }
  if (!equalNutritionJson(canonical, state.document)) return false;
  return db.transaction("rw", db.nutrition_records, db.sync_queue, async () => {
    requireOwner(ownerUserId, expectedGeneration);
    const current = await db.nutrition_records.get(state.id);
    if (current && (current.owner_user_id !== ownerUserId || current.entity_type !== state.entity_type
      || current.sync_state !== "synced" || current.revision > state.revision || (current.remote_revision ?? 0) > state.revision)) return false;
    if (current?.revision === state.revision && !equalNutritionJson(current.document, state.document)) return false;
    const unresolved = await db.sync_queue.where("record_id").equals(state.id).filter(row =>
      row.owner_user_id === ownerUserId && row.kind === "nutrition_command" && !row.resolved_at
      && row.status !== "synced" && row.status !== "cancelled").count();
    if (unresolved) return false;
    await db.nutrition_records.put({ ...state, remote_revision: state.revision, sync_state: "synced" });
    requireOwner(ownerUserId, expectedGeneration);
    return true;
  });
}

/** Keyset pagination avoids Supabase's default result limit truncating history.
 * Each independent aggregate is revision fenced; no totals are cached as truth. */
export async function refreshNutritionRecords(ownerUserId: string): Promise<number> {
  const generation = getOfflineAuthGeneration(); requireOwner(ownerUserId, generation);
  if (typeof navigator !== "undefined" && !navigator.onLine) return 0;
  const client = createClient();
  const { data: auth, error: authError } = await client.auth.getUser();
  requireOwner(ownerUserId, generation);
  if (authError || auth.user?.id !== ownerUserId) throw new Error("Sign in to refresh nutrition records.");
  let imported = 0; let cursor: string | undefined;
  while (true) {
    let request = client.from("nutrition_records").select("id,owner_user_id,entity_type,revision,document,updated_at")
      .eq("owner_user_id", ownerUserId).order("id", { ascending: true }).limit(200);
    if (cursor) request = request.gt("id", cursor);
    const { data, error } = await request.abortSignal(AbortSignal.timeout(15_000));
    requireOwner(ownerUserId, generation);
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error("Invalid nutrition refresh response.");
    for (const row of data) {
      if (typeof row.id !== "string" || (cursor && row.id <= cursor)) throw new Error("Invalid nutrition page order.");
      if (await importRemoteNutritionRecord(row, ownerUserId, generation)) imported++;
      cursor = row.id;
    }
    if (data.length < 200) return imported;
  }
}

/** Export includes the optimistic document, conflicting server version and all
 * immutable pending/failed commands, including earlier explicitly resolved data. */
export async function exportNutritionConflict(ownerUserId: string, id: string): Promise<string> {
  const generation = getOfflineAuthGeneration(); requireOwner(ownerUserId, generation);
  return db.transaction("r", db.nutrition_records, db.sync_queue, async () => {
    const record = await db.nutrition_records.get(id);
    if (!record || record.owner_user_id !== ownerUserId) throw new Error("Nutrition record is unavailable.");
    const operations = await db.sync_queue.where("record_id").equals(id)
      .filter(row => row.owner_user_id === ownerUserId && row.kind === "nutrition_command").toArray();
    requireOwner(ownerUserId, generation);
    return JSON.stringify({ schemaVersion: 1, exportedAt: new Date().toISOString(), record, operations }, null, 2);
  });
}

/** Explicit caller action accepts the saved remote version. Losing local data
 * stays durable on original queue rows and remains available through export. */
export async function acceptRemoteNutritionConflict(ownerUserId: string, id: string): Promise<void> {
  const generation = getOfflineAuthGeneration(); requireOwner(ownerUserId, generation);
  await db.transaction("rw", db.nutrition_records, db.sync_queue, async () => {
    requireOwner(ownerUserId, generation);
    const current = await db.nutrition_records.get(id);
    if (!current || current.owner_user_id !== ownerUserId || !current.conflict?.remote_state) throw new Error("No recoverable remote nutrition version is available.");
    const remote = nutritionStateSchema.parse(current.conflict.remote_state);
    if (remote.owner_user_id !== ownerUserId || remote.id !== id || remote.entity_type !== current.entity_type) throw new Error("Nutrition conflict identity mismatch.");
    const rows = await db.sync_queue.where("record_id").equals(id)
      .filter(row => row.owner_user_id === ownerUserId && row.kind === "nutrition_command" && !row.resolved_at
        && row.status !== "synced" && row.status !== "cancelled").toArray();
    if (rows.some(row => row.status === "in_flight")) throw new Error("Wait for nutrition synchronization before resolving.");
    const resolvedAt = new Date().toISOString();
    for (const row of rows) await db.sync_queue.update(row.id!, {
      status: row.status === "pending" || row.status === "retry_wait" ? "cancelled" : row.status,
      resolved_at: resolvedAt, resolution: "remote_accepted", recovery_document: current.document,
    });
    await db.nutrition_records.put({ ...remote, remote_revision: remote.revision, sync_state: "synced" });
    requireOwner(ownerUserId, generation);
  });
  scheduleSyncAttempt();
}
