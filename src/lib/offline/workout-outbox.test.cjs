// IndexedDB integration with a controlled authenticated HTTP transport. These
// tests do not claim PostgreSQL concurrency or hosted Supabase verification.
const assert = require("node:assert/strict");
const { test, beforeEach, after } = require("node:test");
require("fake-indexeddb/auto");
require("tsx/cjs/api").register({ tsconfig: "tsconfig.json" });

globalThis.window = globalThis;
globalThis.addEventListener = () => undefined;
globalThis.removeEventListener = () => undefined;
let isOnline = true;
Object.defineProperty(globalThis, "navigator", { get: () => ({ onLine: isOnline }), configurable: true });
const owner = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
let authOwner = owner;
const browserPath = require.resolve("../supabase/browser.ts");
require.cache[browserPath] = { id: browserPath, filename: browserPath, loaded: true, exports: { createClient: () => ({
  auth: { getUser: async () => ({ data: { user: authOwner ? { id: authOwner } : null }, error: null }) },
}) } };
const { db } = require("./db.ts");
const engine = require("./sync-engine.ts");
const service = require("../../application/workout-sessions/service.ts");
const domain = require("../../domains/workout-session/index.ts");
const plan = {
  id: "20000000-0000-4000-8000-000000000001", owner_user_id: owner, title: "Plan", status: "active",
  created_at: "2026-12-21T10:00:00.000Z", updated_at: "2026-12-21T10:00:00.000Z",
  plan: { days: [{ day: 1, name: "Upper", exercises: [{ exercise_id: "push-up", exercise_slug: "push-up",
    name_en: "Push-up", sets: 2, reps_min: 8, reps_max: 12, rest_seconds: 60, starting_weight_kg: 0, rep_unit: "repetitions" }] }] },
};
const sessions = new Map();
const receipts = new Map();
let requests = [];
let mode;
let responseHook;
let tamper;

globalThis.fetch = async (url, options) => {
  assert.equal(url, "/api/commands/workout");
  assert.equal(options.credentials, "same-origin");
  const operation = JSON.parse(options.body);
  assert.equal(operation.materializedState, undefined);
  assert.equal(operation.ownerUserId, authOwner);
  requests.push(operation);
  if (mode === "auth") return new Response("{}", { status: 401 });
  if (mode === "network") throw new TypeError("offline");
  let result = receipts.get(operation.operationId);
  if (!result) {
    let current = sessions.get(operation.sessionId);
    if (operation.type === "session.create") {
      const created = domain.createInitialWorkoutSessionState(operation.payload.snapshot);
      assert.equal(created.ok, true);
      const event = { id: operation.operationId, sessionId: operation.sessionId, ownerUserId: owner,
        operation, inverse: null, effectKey: null, status: "synced", undoneBy: null };
      current = { state: created.value, snapshot: operation.payload.snapshot, events: [event] };
      sessions.set(operation.sessionId, current);
    } else {
      const target = operation.type === "operation.undo" ? current.events.find(event => event.id === operation.payload.targetOperationId) : undefined;
      const applied = domain.applyWorkoutSessionOperation(current.state, operation, target);
      if (!applied.ok) return new Response(JSON.stringify({ ok: false, protocolVersion: 2,
        error: { code: applied.error.code === "revision_conflict" ? "conflict" : applied.error.code },
        state: current.state, currentRevision: current.state.revision }), { status: 409 });
      current.state = applied.value.state;
      current.events.push({ ...applied.value.event, status: "synced" });
      if (applied.value.targetEvent) current.events = current.events.map(event => event.id === applied.value.targetEvent.id
        ? { ...applied.value.targetEvent, status: "synced" } : event);
    }
    result = { ok: true, protocolVersion: 2, operation, event: current.events.at(-1), state: current.state,
      receipt: { receiptId: operation.operationId, operationId: operation.operationId, sessionId: operation.sessionId,
        ownerUserId: owner, revisionBefore: operation.expectedRevision, resultingRevision: current.state.revision, processedAt: new Date().toISOString() } };
    receipts.set(operation.operationId, structuredClone(result));
  }
  if (mode === "lost") { mode = undefined; throw new TypeError("lost after commit"); }
  if (responseHook) { const hook = responseHook; responseHook = undefined; await hook(operation, result); }
  result = structuredClone(result);
  if (tamper) tamper(result);
  return new Response(JSON.stringify(result), { status: 200 });
};

beforeEach(async () => {
  db.close(); await db.delete(); await db.open(); engine.setOfflineOwner(owner); authOwner = owner;
  isOnline = true; sessions.clear(); receipts.clear(); requests = []; mode = undefined; responseHook = undefined; tamper = undefined;
});
after(async () => { engine.setOfflineOwner(null); db.close(); await db.delete(); });

async function create() { return service.startWorkoutSession(plan, 1, owner); }
async function complete(session) {
  return service.completeWorkoutSet(session.id, session.state.exercises[0].executionId, session.state.exercises[0].sets[0].id,
    { unit: "repetitions", repetitions: 10, load: null });
}
function remote(sessionId) {
  const current = sessions.get(sessionId);
  return { id: sessionId, owner_user_id: owner, source_plan_id: plan.id, snapshot: current.snapshot, state: current.state,
    status: current.state.status, started_at: current.state.startedAt, updated_at: current.state.updatedAt, created_at: current.state.startedAt,
    remote_revision: current.state.revision, sync_state: "synced", history_complete: true, history_start_revision: 0,
    history_revision: current.state.revision, operation_history: current.events.map(event => {
      const receipt = receipts.get(event.id).receipt;
      return { ...event, operation_type: event.operation.type, created_at: event.operation.createdAt, sync_state: "synced",
        revision_before: receipt.revisionBefore, revision_after: receipt.resultingRevision, receipt_id: receipt.receiptId, accepted_at: receipt.processedAt };
    }) };
}
async function emptyDevice() {
  await db.transaction("rw", db.sync_queue, db.workout_sessions, db.workout_session_operations, async () => {
    await db.sync_queue.clear(); await db.workout_sessions.clear(); await db.workout_session_operations.clear();
  });
}

test("matching authoritative receipts persist canonical history and operation identities", async () => {
  const session = await create(); await complete(session);
  const result = await engine.syncPendingMutations(); assert.equal(result.synced, 2);
  const local = await db.workout_sessions.get(session.id);
  assert.deepEqual(local.state, sessions.get(session.id).state); assert.equal(local.history_revision, 2);
  for (const event of await db.workout_session_operations.toArray()) {
    assert.equal(event.status, "synced"); assert.equal(event.sync_state, "synced"); assert.equal(event.receipt_id, event.id);
  }
  for (const item of await db.sync_queue.toArray()) assert.equal(item.receipt_id, item.client_mutation_id);
});

test("lost committed response survives reopen and retry without duplicate effect or history", async () => {
  const session = await create(); mode = "lost";
  assert.equal((await engine.syncPendingMutations()).failed, 1);
  assert.equal((await db.workout_session_operations.get(session.id)).status, "pending");
  db.close(); await db.open(); await db.sync_queue.toCollection().modify({ next_retry_at: 0 });
  assert.equal((await engine.syncPendingMutations()).synced, 1);
  assert.equal(sessions.get(session.id).state.revision, 1); assert.equal(sessions.get(session.id).events.length, 1);
  assert.equal(requests[0].operationId, requests[1].operationId);
});

test("device A completion hydrates and undoes on B, then A converges with original history retained", async () => {
  const session = await create(); await complete(session); await engine.syncPendingMutations();
  const deviceA = await db.workout_sessions.get(session.id);
  const completionId = sessions.get(session.id).events[1].id;
  await emptyDevice(); assert.equal(await service.importRemoteWorkoutSession(remote(session.id)), true);
  await service.undoWorkoutSessionOperation(session.id, completionId); await engine.syncPendingMutations();
  const canonical = remote(session.id);
  assert.equal(canonical.state.exercises[0].sets[0].status, "pending");
  await emptyDevice(); await db.workout_sessions.put(deviceA);
  assert.equal(await service.importRemoteWorkoutSession(canonical), true);
  assert.deepEqual((await db.workout_sessions.get(session.id)).state, canonical.state);
  assert.equal(await db.workout_session_operations.count(), 3);
  assert.ok((await db.workout_session_operations.get(completionId)).undoneBy);
  await assert.rejects(() => service.undoWorkoutSessionOperation(session.id, completionId));
});

for (const [name, change] of [
  ["missing receipt ID", value => { delete value.receipt.receiptId; }],
  ["wrong owner", value => { value.receipt.ownerUserId = other; }],
  ["wrong session", value => { value.receipt.sessionId = other; }],
  ["wrong operation", value => { value.receipt.operationId = other; }],
  ["invalid revision", value => { value.receipt.resultingRevision += 1; }],
  ["changed accepted payload", value => { value.operation.createdAt = "2025-01-01T00:00:00.000Z"; }],
  ["legacy protocol receipt", value => { delete value.protocolVersion; delete value.operation; delete value.event; }],
]) test(`receipt validation refuses ${name} without acknowledging local work`, async () => {
  const session = await create(); tamper = change;
  assert.equal((await engine.syncPendingMutations()).synced, 0);
  assert.equal((await db.sync_queue.toArray())[0].status, "permanent_failure");
  assert.equal((await db.workout_session_operations.get(session.id)).sync_state, "permanent_failure");
  assert.equal((await db.workout_sessions.get(session.id)).remote_revision, null);
});

test("reclaimed claim ignores old successful response", async () => {
  const session = await create();
  responseHook = async () => { const item = (await db.sync_queue.toArray())[0]; await db.sync_queue.update(item.id, { claim_id: "new-claim" }); };
  assert.equal((await engine.syncPendingMutations()).synced, 0);
  assert.equal((await db.sync_queue.toArray())[0].claim_id, "new-claim");
  assert.equal((await db.workout_sessions.get(session.id)).remote_revision, null);
});

test("A to B to A authentication switch invalidates in-flight success", async () => {
  const session = await create(); responseHook = async () => { engine.setOfflineOwner(other); engine.setOfflineOwner(owner); };
  assert.equal((await engine.syncPendingMutations()).synced, 0);
  assert.equal((await db.sync_queue.toArray())[0].status, "retry_wait");
  assert.equal((await db.workout_sessions.get(session.id)).remote_revision, null);
});

test("older response cannot regress a newer canonical session or history revision", async () => {
  const session = await create();
  responseHook = async () => { await db.workout_sessions.update(session.id, {
    state: { ...session.state, revision: 5 }, remote_revision: 5, history_revision: 5,
  }); };
  await engine.syncPendingMutations();
  const local = await db.workout_sessions.get(session.id);
  assert.equal(local.state.revision, 5); assert.equal(local.remote_revision, 5); assert.equal(local.history_revision, 5);
});

test("expired authentication preserves pending operation and wakes on authentication recovery", async () => {
  const session = await create(); mode = "auth"; await engine.syncPendingMutations();
  let item = (await db.sync_queue.toArray())[0]; assert.equal(item.status, "retry_wait"); assert.equal(item.attempts, 0);
  assert.equal((await db.workout_session_operations.get(session.id)).status, "pending");
  mode = undefined; await engine.wakeAuthenticationRetries(owner); assert.equal((await engine.syncPendingMutations()).synced, 1);
});

test("legacy persisted materialized result is stripped before hardened delivery", async () => {
  await create(); const item = (await db.sync_queue.toArray())[0];
  await db.sync_queue.update(item.id, { payload: { ...item.payload, materializedState: { malicious: true } } });
  assert.equal((await engine.syncPendingMutations()).synced, 1); assert.equal(requests[0].materializedState, undefined);
});

test("a pre-upgrade lost response replays its legacy receipt after restart without claiming inverse history", async () => {
  const session = await create(); await engine.syncPendingMutations(); await complete(session);
  const queued = (await db.sync_queue.toArray()).at(-1);
  const optimistic = await db.workout_sessions.get(session.id);
  await db.sync_queue.update(queued.id, { payload: { ...queued.payload, materializedState: optimistic.state } });
  mode = "lost"; assert.equal((await engine.syncPendingMutations()).failed, 1);
  // Server was upgraded after committing the Phase 4 receipt and before retry.
  const original = receipts.get(queued.client_mutation_id);
  receipts.set(queued.client_mutation_id, { ok: true, receipt: {
    receiptId: original.receipt.receiptId, operationId: original.receipt.operationId, sessionId: original.receipt.sessionId,
    resultingRevision: original.receipt.resultingRevision, processedAt: original.receipt.processedAt,
  }, state: original.state });
  db.close(); await db.open(); await db.sync_queue.toCollection().modify({ next_retry_at: 0 });
  assert.equal((await engine.syncPendingMutations()).synced, 1);
  const event = await db.workout_session_operations.get(queued.client_mutation_id);
  assert.equal(event.inverse, null); assert.equal(event.effectKey, null); assert.equal(event.status, "synced");
  assert.equal((await db.workout_sessions.get(session.id)).history_complete, false);
  await assert.rejects(() => service.undoWorkoutSessionOperation(session.id, event.id), /history/);
  const legacy = { ...remote(session.id), history_start_revision: 2, operation_history: [] };
  assert.equal(await service.importRemoteWorkoutSession(legacy), true);
  await assert.rejects(() => service.undoWorkoutSessionOperation(session.id, event.id), /predates/);
});

for (const status of ["pending", "in_flight", "retry_wait", "conflict", "permanent_failure"]) {
  test(`hydration preserves unresolved local ${status} work`, async () => {
    const session = await create(); await engine.syncPendingMutations();
    const saved = remote(session.id); await complete(session);
    const item = (await db.sync_queue.toArray()).at(-1); await db.sync_queue.update(item.id, { status });
    assert.equal(await service.importRemoteWorkoutSession(saved), false);
    assert.equal((await db.workout_sessions.get(session.id)).state.exercises[0].sets[0].status, "completed");
  });
}

test("incomplete history is explicit and blocks undo until complete anchored hydration", async () => {
  const session = await create(); await complete(session); await engine.syncPendingMutations();
  const canonical = remote(session.id); const completionId = canonical.operation_history[1].id;
  await emptyDevice();
  assert.equal(await service.importRemoteWorkoutSession({ ...canonical, history_complete: false,
    operation_history: canonical.operation_history.slice(0, 1) }), true);
  assert.equal((await db.workout_sessions.get(session.id)).history_complete, false);
  await assert.rejects(() => service.undoWorkoutSessionOperation(session.id, completionId), /history/);
  assert.equal(await service.importRemoteWorkoutSession(canonical), true);
  await service.undoWorkoutSessionOperation(session.id, completionId);
});

test("legacy prefix stays readable and unavailable targets cannot be fabricated; hardened suffix is undoable", async () => {
  const session = await create(); await complete(session); await engine.syncPendingMutations();
  const canonical = remote(session.id); const completion = canonical.operation_history[1];
  const legacy = { ...canonical, history_start_revision: 2, operation_history: [] };
  await emptyDevice(); assert.equal(await service.importRemoteWorkoutSession(legacy), true);
  assert.equal((await db.workout_sessions.get(session.id)).state.exercises[0].sets[0].status, "completed");
  await assert.rejects(() => service.undoWorkoutSessionOperation(session.id, completion.id), /unavailable/);
  // A retained Phase 4 inverse is insufficient evidence of hardened acceptance.
  await db.workout_session_operations.put({ ...completion, revision_after: undefined });
  await assert.rejects(() => service.undoWorkoutSessionOperation(session.id, completion.id), /predates/);
  await db.workout_session_operations.delete(completion.id);
  await service.editWorkoutSet(session.id, session.state.exercises[0].executionId, session.state.exercises[0].sets[0].id,
    { unit: "repetitions", repetitions: 11, load: null });
  await engine.syncPendingMutations();
  const suffix = { ...remote(session.id), history_start_revision: 2, operation_history: remote(session.id).operation_history.slice(2) };
  await emptyDevice(); assert.equal(await service.importRemoteWorkoutSession(suffix), true);
  await service.undoWorkoutSessionOperation(session.id, suffix.operation_history[0].id);
  assert.equal((await db.workout_sessions.get(session.id)).state.exercises[0].sets[0].performance.repetitions, 10);
});

test("repeated complete hydration deduplicates history and rejects stale session revision", async () => {
  const session = await create(); await engine.syncPendingMutations(); const old = remote(session.id);
  await complete(session); await engine.syncPendingMutations(); const canonical = remote(session.id);
  await emptyDevice(); assert.equal(await service.importRemoteWorkoutSession(canonical), true);
  assert.equal(await service.importRemoteWorkoutSession(canonical), true); assert.equal(await db.workout_session_operations.count(), 2);
  assert.equal(await service.importRemoteWorkoutSession(old), false); assert.equal((await db.workout_sessions.get(session.id)).state.revision, 2);
});

for (const [name, change] of [
  ["wrong owner", value => { value.owner_user_id = other; }],
  ["unvalidated state", value => { value.state.exercises[0].sets[0].status = "unknown"; }],
  ["missing history revision", value => { delete value.history_revision; }],
  ["false completeness", value => { value.operation_history = []; }],
  ["receipt identity", value => { value.operation_history[0].receipt_id = other; }],
  ["operation revision", value => { value.operation_history[0].revision_before = 5; }],
]) test(`hydration rejects ${name} atomically`, async () => {
  const session = await create(); await engine.syncPendingMutations(); const value = structuredClone(remote(session.id));
  await emptyDevice(); change(value); assert.equal(await service.importRemoteWorkoutSession(value), false);
  assert.equal(await db.workout_sessions.count(), 0); assert.equal(await db.workout_session_operations.count(), 0);
});
