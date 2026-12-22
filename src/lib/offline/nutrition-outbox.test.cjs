// IndexedDB + controlled authenticated HTTP. PostgreSQL/RLS assertions live in
// the real-database nutrition suite; these tests exercise durable local behavior.
const assert = require("node:assert/strict");
const { test, beforeEach, after } = require("node:test");
require("fake-indexeddb/auto");
const Dexie = require("dexie").default;
require("tsx/cjs/api").register({ tsconfig: "tsconfig.json" });
globalThis.window = globalThis;
globalThis.addEventListener = () => undefined;
globalThis.removeEventListener = () => undefined;
let online = true;
Object.defineProperty(globalThis, "navigator", { configurable: true, get: () => ({ onLine: online }) });
const owner = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
const at = "2026-12-22T12:00:00.000Z";
let authOwner = owner;
const states = new Map(); const receipts = new Map();
let requests = []; let mode; let responseHook; let tamper; let readHook;
const browserPath = require.resolve("../supabase/browser.ts");
require.cache[browserPath] = { id: browserPath, filename: browserPath, loaded: true, exports: { createClient: () => ({
  auth: { getUser: async () => ({ data: { user: authOwner ? { id: authOwner } : null }, error: null }) },
  from: table => {
    assert.equal(table, "nutrition_records"); let selectedOwner; let cursor; let limit = 200;
    const query = {
      select: () => query, eq: (_key, value) => { selectedOwner = value; return query; }, order: () => query,
      limit: value => { limit = value; return query; }, gt: (_key, value) => { cursor = value; return query; },
      abortSignal: async () => {
        const rows = [...states.values()].filter(row => row.owner_user_id === selectedOwner && (!cursor || row.id > cursor))
          .sort((a, b) => a.id.localeCompare(b.id)).slice(0, limit);
        if (readHook) { const hook = readHook; readHook = undefined; await hook(); }
        return { data: structuredClone(rows), error: null };
      },
    }; return query;
  },
}) } };
const { db } = require("./db.ts");
const engine = require("./sync-engine.ts");
const service = require("../../application/nutrition/service.ts");
const domain = require("../../domains/nutrition/index.ts");

function food(ownerUserId = owner, id = crypto.randomUUID()) {
  return { schemaVersion: 1, id, ownerUserId, kind: "food", createdAt: at, updatedAt: at,
    name: { en: "Label food", ar: "طعام" }, category: "user", description: null,
    nutrition: { basis: { value: 100, unit: "g" }, facts: { calories: 200, proteinG: 10, carbohydrateG: 25, fatG: 5, fiberG: null } },
    conversions: [{ unit: "serving", label: "Portion", quantity: { value: 50, unit: "g" } }],
    gramsPerMilliliter: null, source: { kind: "label", reference: "User supplied label" }, quality: "label", imageRef: null };
}
async function save(document = food(), revision = null) { return service.persistNutritionDocument(document.ownerUserId, document.kind, document, revision); }
function changed(record, patch = {}) {
  return { ...structuredClone(record.document), ...patch, updatedAt: new Date(Date.parse(record.document.updatedAt) + 1_000).toISOString() };
}
function observeNutritionWrites() {
  let count = 0;
  const subscriptions = [];
  for (const table of [db.nutrition_records, db.sync_queue]) {
    for (const event of ["creating", "updating", "deleting"]) {
      const listener = () => { count++; };
      table.hook(event, listener);
      subscriptions.push(() => table.hook(event).unsubscribe(listener));
    }
  }
  return { get count() { return count; }, stop: () => subscriptions.forEach(unsubscribe => unsubscribe()) };
}
globalThis.fetch = async (url, options) => {
  assert.equal(url, "/api/commands/nutrition"); assert.equal(options.credentials, "same-origin");
  const operation = JSON.parse(options.body); requests.push(operation);
  assert.equal(operation.ownerUserId, authOwner);
  if (mode === "network") throw new TypeError("offline");
  if (mode === "auth") return new Response("{}", { status: 401 });
  if (mode === "server") return new Response("{}", { status: 503, headers: { "retry-after": "1" } });
  if (mode === "badjson") return new Response("invalid", { status: 200 });
  let result = receipts.get(operation.operationId);
  if (result && !domain.equalNutritionJson(result.operation, operation)) return new Response(JSON.stringify({ ok: false, error: { code: "idempotency_key_reuse" } }), { status: 400 });
  if (!result) {
    const current = states.get(operation.entityId) ?? null;
    if ((current?.revision ?? null) !== operation.expectedRevision) return new Response(JSON.stringify({
      ok: false, protocolVersion: 1, error: { code: "conflict" }, currentRevision: current?.revision ?? null, state: current,
    }), { status: 409 });
    const state = domain.applyNutritionOperation(current, operation);
    states.set(state.id, structuredClone(state));
    result = { ok: true, protocolVersion: 1, operation, state, receipt: { receiptId: operation.operationId,
      operationId: operation.operationId, entityId: operation.entityId, entityType: operation.entityType,
      ownerUserId: operation.ownerUserId, revisionBefore: operation.expectedRevision, resultingRevision: state.revision, processedAt: at } };
    receipts.set(operation.operationId, structuredClone(result));
  }
  if (mode === "lost") { mode = undefined; throw new TypeError("lost committed response"); }
  if (responseHook) { const hook = responseHook; responseHook = undefined; await hook(operation, result); }
  result = structuredClone(result); if (tamper) tamper(result);
  return new Response(JSON.stringify(result), { status: 200 });
};
beforeEach(async () => {
  db.close(); await db.delete(); await db.open();
  engine.setOfflineOwner(owner); authOwner = owner; online = true;
  states.clear(); receipts.clear(); requests = []; mode = undefined; responseHook = undefined; tamper = undefined; readHook = undefined;
});
after(async () => { engine.setOfflineOwner(null); db.close(); await db.delete(); });

test("offline create and fractional edit survive restart in existing queue then drain FIFO", async () => {
  online = false; const first = await save();
  const edited = changed(first); edited.nutrition.facts.proteinG = 10.125;
  await save(edited, first.revision);
  assert.equal((await engine.syncPendingMutations()).reason, "offline");
  db.close(); await db.open(); assert.equal(await db.sync_queue.count(), 2);
  online = true; assert.equal((await engine.syncPendingMutations()).synced, 2);
  const local = await service.getNutritionRecord(owner, first.id);
  assert.equal(local.sync_state, "synced"); assert.equal(local.remote_revision, 2);
  assert.equal(local.document.nutrition.facts.proteinG, 10.125);
  assert.deepEqual(requests.map(row => row.expectedRevision), [null, 1]);
});

test("local record and queue writes roll back atomically", async () => {
  const add = db.sync_queue.add;
  db.sync_queue.add = async () => { throw new Error("queue write failed"); };
  try { await assert.rejects(save(), /queue write failed/); } finally { db.sync_queue.add = add; }
  assert.equal(await db.nutrition_records.count(), 0); assert.equal(await db.sync_queue.count(), 0);
});

test("oversized meal is rejected before creating an undeliverable outbox command", async () => {
  const base = food(); base.source.reference = "س".repeat(2_000);
  const snapshot = domain.createFoodSnapshot(base);
  const meal = { schemaVersion: 1, id: crypto.randomUUID(), ownerUserId: owner, kind: "meal", createdAt: at, updatedAt: at,
    occurredAt: at, timeZone: "Africa/Cairo", category: "lunch", notes: null,
    entries: Array.from({ length: 150 }, () => ({ id: crypto.randomUUID(), quantity: { value: 1, unit: "g" }, snapshot,
      nutrition: domain.unknownNutritionFacts() })) };
  await assert.rejects(save(meal), /size limit/);
  assert.equal(await db.nutrition_records.count(), 0); assert.equal(await db.sync_queue.count(), 0);
});

test("lost committed response reuses operation ID and acknowledges once after restart", async () => {
  const first = await save(); mode = "lost";
  assert.equal((await engine.syncPendingMutations()).failed, 1);
  assert.equal(states.get(first.id).revision, 1);
  db.close(); await db.open(); await db.sync_queue.toCollection().modify({ next_retry_at: 0 });
  assert.equal((await engine.syncPendingMutations()).synced, 1);
  assert.equal(states.get(first.id).revision, 1); assert.equal(receipts.size, 1);
  assert.equal(requests[0].operationId, requests[1].operationId);
  const queued = (await db.sync_queue.toArray())[0];
  assert.equal(queued.receipt_id, queued.client_mutation_id); assert.equal(queued.resulting_revision, 1);
});

test("same-account unchanged saves preserve pending and synced records without writes or delivery", async () => {
  const first = await save();
  for (const syncFirst of [false, true]) {
    if (syncFirst) assert.equal((await engine.syncPendingMutations()).synced, 1);
    const current = await db.nutrition_records.get(first.id);
    const queue = await db.sync_queue.toArray();
    const delivered = { requests: requests.length, states: states.size, receipts: receipts.size };
    const writes = observeNutritionWrites();
    try {
      assert.deepEqual(await save(current.document, current.revision), current);
      assert.equal(writes.count, 0);
    } finally { writes.stop(); }
    assert.deepEqual(await db.nutrition_records.toArray(), [current]);
    assert.deepEqual(await db.sync_queue.toArray(), queue);
    assert.deepEqual({ requests: requests.length, states: states.size, receipts: receipts.size }, delivered);
  }
});

for (const returnToOwner of [false, true]) {
  const accountPath = returnToOwner ? "A to B to A" : "A to B";
  test(`unchanged save rejects ${accountPath} after its initial asynchronous read`, { timeout: 5_000 }, async () => {
    const first = await save();
    const records = await db.nutrition_records.toArray();
    const queue = await db.sync_queue.toArray();
    const writes = observeNutritionWrites();
    let readCompleted; let resumeRead; let paused = false;
    const afterRead = new Promise(resolve => { readCompleted = resolve; });
    const resumed = new Promise(resolve => { resumeRead = resolve; });
    const originalGet = db.nutrition_records.get;
    db.nutrition_records.get = async function (key) {
      const current = await originalGet.call(this, key);
      if (key === first.id && !paused) {
        paused = true;
        // Keep this real Dexie transaction active while the account changes.
        const waiting = Dexie.waitFor(resumed);
        readCompleted();
        await waiting;
      }
      return current;
    };
    try {
      const rejected = assert.rejects(save(first.document, first.revision), /signed-in nutrition account changed/);
      await afterRead;
      engine.setOfflineOwner(other); authOwner = other;
      if (returnToOwner) { engine.setOfflineOwner(owner); authOwner = owner; }
      resumeRead();
      await rejected;
      assert.equal(writes.count, 0);
      assert.deepEqual(await db.nutrition_records.toArray(), records);
      assert.deepEqual(await db.sync_queue.toArray(), queue);
      assert.equal(await db.nutrition_records.where("owner_user_id").equals(other).count(), 0);
      assert.equal(await db.sync_queue.where("owner_user_id").equals(other).count(), 0);
      assert.equal(requests.length, 0); assert.equal(states.size, 0); assert.equal(receipts.size, 0);
    } finally {
      resumeRead();
      db.nutrition_records.get = originalGet;
      writes.stop();
    }
  });
}

test("two stale editors cannot overwrite optimistic local state", async () => {
  const first = await save();
  const results = await Promise.allSettled([save(changed(first, { category: "A" }), 1), save(changed(first, { category: "B" }), 1)]);
  assert.equal(results.filter(row => row.status === "fulfilled").length, 1);
  assert.equal(results.filter(row => row.status === "rejected").length, 1);
  assert.equal(await db.sync_queue.count(), 2); assert.equal((await db.nutrition_records.get(first.id)).revision, 2);
});

test("ack preserves later optimistic work created while response is in flight", async () => {
  const first = await save();
  responseHook = async () => { await save(changed(first, { category: "later" }), 1); };
  assert.equal((await engine.syncPendingMutations()).synced, 2);
  const local = await db.nutrition_records.get(first.id);
  assert.equal(local.document.category, "later"); assert.equal(local.revision, 2); assert.equal(local.sync_state, "synced");
});

test("stale multi-device edit preserves conflict, blocks successors, and unrelated foods progress", async () => {
  const first = await save(); await engine.syncPendingMutations();
  const remote = states.get(first.id); const remoteDoc = changed(remote, { category: "remote" });
  states.set(first.id, { ...remote, revision: 2, document: remoteDoc, updated_at: remoteDoc.updatedAt });
  const local = await save(changed(first, { category: "local" }), 1);
  await save(changed(local, { category: "later local" }), 2);
  const unrelated = await save();
  const summary = await engine.syncPendingMutations(); assert.equal(summary.conflicts, 1); assert.equal(summary.synced, 1);
  assert.equal((await db.nutrition_records.get(unrelated.id)).sync_state, "synced");
  const conflict = await db.nutrition_records.get(first.id);
  assert.equal(conflict.document.category, "later local"); assert.equal(conflict.conflict.remote_state.document.category, "remote");
  assert.equal(conflict.sync_state, "conflict");
  await assert.rejects(save(changed(conflict), 3), /conflict/);
  const exported = JSON.parse(await service.exportNutritionConflict(owner, first.id));
  assert.equal(exported.record.document.category, "later local"); assert.equal(exported.operations.length, 3);
  await service.acceptRemoteNutritionConflict(owner, first.id);
  const accepted = await db.nutrition_records.get(first.id); assert.equal(accepted.document.category, "remote");
  const recovery = (await db.sync_queue.toArray()).filter(row => row.resolved_at);
  assert.equal(recovery.length, 2); assert.equal(recovery[0].recovery_document.category, "later local");
  await save(changed(accepted, { category: "after resolution" }), 2);
  assert.equal((await engine.syncPendingMutations()).synced, 1);
});

test("network/server retries and authentication retain immutable pending payload", async () => {
  await save(); const original = (await db.sync_queue.toArray())[0].payload;
  for (const failure of ["network", "server", "auth"]) {
    mode = failure; await db.sync_queue.toCollection().modify({ next_retry_at: 0 });
    const result = await engine.syncPendingMutations(); assert.equal(result.failed, 1);
    const row = (await db.sync_queue.toArray())[0]; assert.equal(row.status, "retry_wait");
    assert.deepEqual(row.payload, original);
  }
  const row = (await db.sync_queue.toArray())[0]; assert.equal(row.attempts, 2);
  mode = undefined; await engine.wakeAuthenticationRetries(owner);
  assert.equal((await engine.syncPendingMutations()).synced, 1);
});

test("account B never sends or reads account A records", async () => {
  const first = await save(); engine.setOfflineOwner(other); authOwner = other;
  assert.equal((await engine.syncPendingMutations()).synced, 0); assert.equal(requests.length, 0);
  assert.equal((await service.listNutritionRecords(other)).length, 0);
  assert.equal(await service.getNutritionRecord(other, first.id), undefined);
  await assert.rejects(save(first.document, 1), /account changed/);
  await assert.rejects(service.exportNutritionConflict(other, first.id), /unavailable/);
  await save(food(other)); assert.equal((await engine.syncPendingMutations()).synced, 1);
  assert.equal((await db.nutrition_records.get(first.id)).sync_state, "pending");
});

test("A to B to A switch fences in-flight acknowledgment and retries original receipt", async () => {
  const first = await save();
  responseHook = async () => { engine.setOfflineOwner(other); engine.setOfflineOwner(owner); };
  assert.equal((await engine.syncPendingMutations()).synced, 0);
  assert.equal((await db.nutrition_records.get(first.id)).sync_state, "pending");
  assert.equal((await engine.syncPendingMutations()).synced, 1); assert.equal(states.get(first.id).revision, 1);
});

test("malformed and tampered success receipts never acknowledge local data", async () => {
  const alterations = [
    value => { value.receipt.ownerUserId = other; }, value => { value.receipt.entityId = crypto.randomUUID(); },
    value => { value.receipt.resultingRevision = 8; }, value => { value.operation.payload.document.category = "tampered"; },
    value => { value.state.document.nutrition.facts.calories = 999; }, value => { value.receipt.receiptId = crypto.randomUUID(); },
  ];
  for (const alter of alterations) {
    const first = await save(); tamper = alter; assert.equal((await engine.syncPendingMutations()).failed, 1);
    const queue = await db.sync_queue.where("record_id").equals(first.id).first(); assert.equal(queue.status, "permanent_failure");
    assert.equal((await db.nutrition_records.get(first.id)).sync_state, "conflict"); tamper = undefined;
  }
});

test("replaced and expired delivery claims cannot acknowledge", async () => {
  const first = await save();
  responseHook = async operation => {
    const row = await db.sync_queue.where("client_mutation_id").equals(operation.operationId).first();
    await db.sync_queue.update(row.id, { claim_id: "replacement", claim_expires_at: Date.now() + 45_000 });
  };
  assert.equal((await engine.syncPendingMutations()).synced, 0);
  assert.equal((await db.nutrition_records.get(first.id)).sync_state, "pending");
  await db.sync_queue.toCollection().modify({ claim_expires_at: 0 });
  assert.equal((await engine.syncPendingMutations()).synced, 1);
  const second = await save();
  responseHook = async operation => {
    const row = await db.sync_queue.where("client_mutation_id").equals(operation.operationId).first();
    await db.sync_queue.update(row.id, { claim_expires_at: 0 });
  };
  assert.equal((await engine.syncPendingMutations()).synced, 0);
  assert.equal((await db.nutrition_records.get(second.id)).sync_state, "pending");
  assert.equal((await engine.syncPendingMutations()).synced, 1);
});

test("payload changed during delivery cannot acknowledge the changed queue command", async () => {
  const first = await save(); responseHook = async operation => {
    const row = await db.sync_queue.where("client_mutation_id").equals(operation.operationId).first();
    await db.sync_queue.update(row.id, { payload: { ...row.payload, createdAt: "2026-12-22T13:00:00.000Z" } });
  };
  assert.equal((await engine.syncPendingMutations()).synced, 0);
  assert.equal((await db.nutrition_records.get(first.id)).sync_state, "pending");
});

test("lost cross-tab queue lease cannot acknowledge nutrition even with original claim", async () => {
  const first = await save(); responseHook = async () => {
    await db.sync_meta.update("queue-flush", { owner: "another-tab", expires_at: Date.now() + 45_000 });
  };
  assert.equal((await engine.syncPendingMutations()).synced, 0);
  assert.equal((await db.nutrition_records.get(first.id)).sync_state, "pending");
  assert.equal((await db.sync_queue.toArray())[0].status, "retry_wait");
  await db.sync_meta.update("queue-flush", { expires_at: 0 });
  assert.equal((await engine.syncPendingMutations()).synced, 1);
});

test("invalid response after lease loss cannot store a terminal failure and original command recovers", async () => {
  const first = await save();
  responseHook = async () => { await db.sync_meta.update("queue-flush", { owner: "other-tab", expires_at: Date.now() + 45_000 }); };
  tamper = result => { result.receipt.resultingRevision = 99; };
  assert.equal((await engine.syncPendingMutations()).synced, 0);
  let queued = (await db.sync_queue.toArray())[0];
  assert.equal(queued.status, "in_flight"); assert.equal(queued.attempts, 0);
  assert.equal(queued.last_error_classification, undefined); assert.equal(queued.receipt_id, undefined);
  assert.equal((await db.nutrition_records.get(first.id)).sync_state, "pending");
  assert.equal((await db.nutrition_records.get(first.id)).conflict, undefined);
  await db.sync_meta.update("queue-flush", { expires_at: 0 });
  await db.sync_queue.update(queued.id, { claim_expires_at: 0 }); tamper = undefined;
  assert.equal((await engine.syncPendingMutations()).synced, 1);
  queued = (await db.sync_queue.toArray())[0]; assert.equal(queued.status, "synced");
  assert.equal(states.get(first.id).revision, 1); assert.equal(queued.attempts, 0);
});

test("invalid response after claim expiry leaves all local outcome metadata unchanged and retry recovers", async () => {
  const first = await save(); responseHook = async operation => {
    const queued = await db.sync_queue.where("client_mutation_id").equals(operation.operationId).first();
    await db.sync_queue.update(queued.id, { claim_expires_at: 0 });
  };
  tamper = result => { result.receipt.ownerUserId = other; };
  assert.equal((await engine.syncPendingMutations()).synced, 0);
  const queued = (await db.sync_queue.toArray())[0];
  assert.equal(queued.status, "in_flight"); assert.equal(queued.attempts, 0);
  assert.equal(queued.last_error, undefined); assert.equal(queued.receipt_id, undefined);
  assert.equal((await db.nutrition_records.get(first.id)).sync_state, "pending");
  assert.equal((await db.nutrition_records.get(first.id)).conflict, undefined);
  tamper = undefined; assert.equal((await engine.syncPendingMutations()).synced, 1);
  assert.equal(states.get(first.id).revision, 1);
});

test("invalid response for an older payload cannot poison a replaced command and later recovery sends new identity", async () => {
  const first = await save(); let replacement;
  responseHook = async oldOperation => {
    const queued = await db.sync_queue.where("client_mutation_id").equals(oldOperation.operationId).first();
    const document = changed(first, { category: "replacement draft" });
    replacement = { ...oldOperation, operationId: crypto.randomUUID(), expectedRevision: 1, createdAt: document.updatedAt, payload: { document } };
    const next = domain.applyNutritionOperation(states.get(first.id), replacement);
    await db.transaction("rw", db.sync_queue, db.nutrition_records, async () => {
      await db.sync_queue.update(queued.id, { client_mutation_id: replacement.operationId, payload: replacement });
      await db.nutrition_records.put({ ...next, remote_revision: 1, sync_state: "pending" });
    });
  };
  tamper = result => { result.receipt.receiptId = crypto.randomUUID(); };
  assert.equal((await engine.syncPendingMutations()).synced, 0);
  let queued = (await db.sync_queue.toArray())[0];
  assert.equal(queued.status, "in_flight"); assert.equal(queued.attempts, 0); assert.equal(queued.last_error, undefined);
  assert.equal(queued.client_mutation_id, replacement.operationId); assert.deepEqual(queued.payload, replacement);
  const local = await db.nutrition_records.get(first.id);
  assert.equal(local.document.category, "replacement draft"); assert.equal(local.conflict, undefined); assert.equal(local.sync_state, "pending");
  tamper = undefined; await db.sync_queue.update(queued.id, { claim_expires_at: 0 });
  assert.equal((await engine.syncPendingMutations()).synced, 1);
  queued = (await db.sync_queue.toArray())[0]; assert.equal(queued.receipt_id, replacement.operationId);
  assert.equal(states.get(first.id).revision, 2); assert.equal(states.get(first.id).document.category, "replacement draft");
});

test("pull restores another device, refuses dirty and older records, and fences account changes", async () => {
  const first = await save(); await engine.syncPendingMutations(); const remote = states.get(first.id);
  await db.nutrition_records.clear(); await db.sync_queue.clear();
  assert.equal(await service.refreshNutritionRecords(owner), 1);
  const imported = await service.getNutritionRecord(owner, first.id); assert.equal(imported.remote_revision, 1);
  await save(changed(imported, { category: "unsent" }), 1);
  assert.equal(await service.importRemoteNutritionRecord(remote, owner), false);
  assert.equal((await service.getNutritionRecord(owner, first.id)).document.category, "unsent");
  assert.equal(await service.importRemoteNutritionRecord({ ...remote, owner_user_id: other }, owner), false);
  readHook = async () => { engine.setOfflineOwner(other); engine.setOfflineOwner(owner); };
  await assert.rejects(service.refreshNutritionRecords(owner), /account changed/);
});

test("pull paginates beyond the server page limit without dropping records", async () => {
  for (let index = 0; index < 203; index++) {
    const doc = food(); states.set(doc.id, { id: doc.id, owner_user_id: owner, entity_type: "food", revision: 1, document: doc, updated_at: at });
  }
  assert.equal(await service.refreshNutritionRecords(owner), 203);
  assert.equal((await service.listNutritionRecords(owner)).length, 203);
});

test("PostgREST UTC timestamp spelling imports while mismatched instants are rejected", async () => {
  const doc = food();
  const remote = { id: doc.id, owner_user_id: owner, entity_type: "food", revision: 1, document: doc,
    updated_at: "2026-12-22T12:00:00+00:00" };
  assert.equal(await service.importRemoteNutritionRecord(remote, owner), true);
  assert.equal((await db.nutrition_records.get(doc.id)).updated_at, at);
  assert.equal(await service.importRemoteNutritionRecord({ ...remote, revision: 2, updated_at: "2026-12-22T12:00:01+00:00" }, owner), false);
});

test("meal snapshots remain readable after catalog edits, quantity edit and entry removal sync", async () => {
  const catalog = await save(); const snapshot = domain.createFoodSnapshot(catalog.document);
  const meal = { schemaVersion: 1, id: crypto.randomUUID(), ownerUserId: owner, kind: "meal", createdAt: at, updatedAt: at,
    occurredAt: at, timeZone: "Africa/Cairo", category: "custom: after training", notes: null,
    entries: [{ id: crypto.randomUUID(), quantity: { value: 0.5, unit: "serving" }, snapshot, nutrition: domain.unknownNutritionFacts() }] };
  const logged = await save(meal); assert.equal(logged.document.entries[0].nutrition.calories, 50);
  const updatedFood = changed(catalog); updatedFood.nutrition.facts.calories = 800; await save(updatedFood, 1);
  const editedMeal = changed(logged); editedMeal.entries[0].quantity.value = 1.5;
  const edited = await save(editedMeal, 1); assert.equal(edited.document.entries[0].nutrition.calories, 150);
  assert.equal((await engine.syncPendingMutations()).synced, 4);
  assert.equal(states.get(meal.id).document.entries[0].snapshot.nutrition.facts.calories, 200);
  await save({ ...changed(edited), entries: [] }, 2); assert.equal((await engine.syncPendingMutations()).synced, 1);
  assert.equal(states.get(meal.id).document.entries.length, 0);
});

test("additive Dexie v9 upgrade preserves v8 workout and pending queue records", async () => {
  engine.setOfflineOwner(null); db.close(); await db.delete();
  const Dexie = require("dexie").default; const legacy = new Dexie("IronPulseAI");
  legacy.version(8).stores({
    workout_sessions: "id, owner_user_id, status, source_plan_id, started_at, updated_at, [owner_user_id+status], [owner_user_id+started_at]",
    workout_session_operations: "id, sessionId, ownerUserId, operation_type, created_at, sync_state, [ownerUserId+sessionId+created_at]",
    sync_queue: "++id, kind, table, record_id, owner_user_id, created_at, status, &client_mutation_id, command_type, [owner_user_id+created_at], [owner_user_id+status], [owner_user_id+record_id]",
  });
  await legacy.open(); const id = crypto.randomUUID();
  await legacy.table("workout_sessions").put({ id, owner_user_id: owner, status: "active", state: { retained: true } });
  await legacy.table("sync_queue").add({ kind: "workout_session_operation", table: "workout_sessions", record_id: id,
    owner_user_id: owner, client_mutation_id: id, payload: { retained: true }, status: "pending", attempts: 0, created_at: at });
  legacy.close(); await db.open(); engine.setOfflineOwner(owner);
  assert.equal(db.verno, 9); assert.equal((await db.workout_sessions.get(id)).state.retained, true);
  assert.equal((await db.sync_queue.toArray())[0].status, "pending"); assert.equal(await db.nutrition_records.count(), 0);
});
