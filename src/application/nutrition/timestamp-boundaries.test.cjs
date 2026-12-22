// Isolated fake IndexedDB verifies application boundary behavior only; no user
// browser storage, hosted service, or PostgreSQL guarantee is exercised here.
const assert = require("node:assert/strict");
const { test, after } = require("node:test");
require("fake-indexeddb/auto");
require("tsx/cjs/api").register({ tsconfig: "tsconfig.json" });

const owner = "10000000-0000-4000-8000-000000000001";
const at = "2026-12-22T12:00:00.000Z";
const syncPath = require.resolve("../../lib/offline/sync.ts");
require.cache[syncPath] = { id: syncPath, filename: syncPath, loaded: true, exports: {
  getOfflineOwner: () => owner,
  getOfflineAuthGeneration: () => 1,
  scheduleSyncAttempt: () => undefined,
} };
const browserPath = require.resolve("../../lib/supabase/browser.ts");
require.cache[browserPath] = { id: browserPath, filename: browserPath, loaded: true, exports: {
  createClient: () => { throw new Error("This boundary test must never connect to Supabase."); },
} };
const { db } = require("../../lib/offline/db.ts");
const service = require("./service.ts");
const domain = require("../../domains/nutrition/index.ts");

function meal() {
  return { schemaVersion: 1, id: crypto.randomUUID(), ownerUserId: owner, kind: "meal", createdAt: at, updatedAt: at,
    occurredAt: at, timeZone: "UTC", category: "test", notes: null, entries: [] };
}
function state(document = meal(), updated_at = document.updatedAt) {
  return { id: document.id, owner_user_id: owner, entity_type: "meal", revision: 1, document, updated_at };
}
after(() => db.close());

test("local persistence rejects unsupported timestamps before any record or command is saved", async () => {
  const first = meal();
  const saved = await service.persistNutritionDocument(owner, "meal", first, null);
  assert.deepEqual(saved.document, first);
  const recordsBefore = await db.nutrition_records.count();
  const queueBefore = await db.sync_queue.count();
  for (const value of ["+010000-01-01T00:00:00.000Z", "0000-01-01T00:00:00.000Z",
    "2026-02-30T12:00:00.000Z", "2026-12-22T12:00:00.000", "2026-12-22T14:00:00.000+02:00"]) {
    for (const key of ["createdAt", "updatedAt", "occurredAt"]) {
      const invalid = { ...meal(), [key]: value };
      await assert.rejects(service.persistNutritionDocument(owner, "meal", invalid, null), /canonical UTC instant/, `${key}: ${value}`);
    }
  }
  assert.equal(await db.nutrition_records.count(), recordsBefore);
  assert.equal(await db.sync_queue.count(), queueBefore);
  assert.deepEqual((await service.getNutritionRecord(owner, first.id)).document, first);
});

test("remote imports normalize only transport timestamps and preserve strict document time boundaries", async () => {
  const canonical = state(meal(), "2026-12-22T14:00:00+02:00");
  assert.equal(await service.importRemoteNutritionRecord(canonical, owner), true);
  const imported = await service.getNutritionRecord(owner, canonical.id);
  assert.equal(imported.updated_at, at);
  assert.deepEqual(imported.document, canonical.document);
  assert.equal(domain.summarizeDay([imported.document], "2026-12-22", "UTC", owner).meals.length, 1);
  for (const occurredAt of ["+010000-01-01T00:00:00.000Z", "0000-01-01T00:00:00.000Z",
    "2026-02-30T12:00:00.000Z", "2026-12-22T12:00:00.000", "2026-12-22T14:00:00.000+02:00"]) {
    const invalid = state({ ...meal(), occurredAt });
    assert.equal(await service.importRemoteNutritionRecord(invalid, owner), false, occurredAt);
    assert.equal(await service.getNutritionRecord(owner, invalid.id), undefined);
  }
  for (const updated_at of ["+010000-01-01T00:00:00.000Z", "0000-01-01T00:00:00.000Z"]) {
    assert.equal(await service.importRemoteNutritionRecord(state(meal(), updated_at), owner), false, updated_at);
  }
  for (const updated_at of ["2026-12-22T12:00:00.000", "2026-02-30T12:00:00.000Z"]) {
    // Match the document to Date.parse's interpretation so rejection proves
    // input validation rather than an incidental document/transport mismatch.
    const interpreted = new Date(updated_at).toISOString();
    const invalid = state({ ...meal(), createdAt: interpreted, updatedAt: interpreted }, updated_at);
    assert.equal(await service.importRemoteNutritionRecord(invalid, owner), false, updated_at);
    assert.equal(await service.getNutritionRecord(owner, invalid.id), undefined);
  }
  for (const value of ["0001-01-01T00:00:00.000Z", "9999-12-31T23:59:59.999Z"]) {
    const boundary = state({ ...meal(), createdAt: value, updatedAt: value, occurredAt: value });
    assert.equal(await service.importRemoteNutritionRecord(boundary, owner), true, value);
    assert.deepEqual((await service.getNutritionRecord(owner, boundary.id)).document, boundary.document);
  }
  assert.equal(await db.sync_queue.where("record_id").equals(canonical.id).count(), 0);
});
